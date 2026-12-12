// Config/httpServer.js
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const path = require("path");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { TIME } = require("../Utils/Constants");
const swaggerUi = require("swagger-ui-express");
const swaggerDocument = require("../api-docs.json");

let Routes;
try {
  Routes = require("../Routes");
} catch (error) {
  console.error("ERROR LOADING ROUTES:", error.message);
  console.error(error.stack);
  throw error;
}

const app = express();

app.disable("x-powered-by");

// Trust the reverse proxy (e.g., Vercel/NGINX/Heroku) so req.ip uses X-Forwarded-For
// This must be set BEFORE using rate limiting or anything that relies on client IP
// On Vercel, trusting the first proxy is sufficient
app.set("trust proxy", 1);

// --- GLOBAL MIDDLEWARE ---

// 1. Set security HTTP headers
app.use(helmet());

// 2. Enable CORS - restrict to specific frontend domains
//    Origins come from Config/AllowedOrigins.js: *.dynamicsroute.tech always;
//    localhost/dev.* only when ENABLE_LOCAL_DEV_ORIGINS=true (dev sandbox).
const { allowedOrigins } = require("./AllowedOrigins");
const corsOptions = {
  origin: allowedOrigins(),
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
  allowedHeaders: ["Content-Type", "Authorization", "X-API-Key"],
  credentials: true,
};
app.use(cors(corsOptions));

// CSRF defense-in-depth: rejects cross-site state-changing requests that would
// otherwise ride the session cookie. Runs after CORS, before routes.
// cookie-parser must already be mounted so the CSRF check can see req.cookies.
const csrfOriginCheck = require("../Middleware/CsrfOriginCheck");
app.use(cookieParser());
app.use(csrfOriginCheck);

// 3. Rate Limiting - Protect against brute-force/DoS attacks
const limiter = rateLimit({
  windowMs: TIME.HOUR_MS, // 1 hour
  max: 20000, // Limit each IP to 20,000 requests per windowMs
  message: "Too many requests from this IP, please try again in an hour!",
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter); // Apply to all requests

// Auth-specific rate limiting
const authLimiter = rateLimit({
  windowMs: TIME.FIFTEEN_MINUTES_MS,
  max: 2000,
  message: { error: "Too many attempts, please try again later" },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api/user", authLimiter);

// HSTS header middleware
app.use((req, res, next) => {
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  );
  next();
});

// --- LOGGING ---
const requestId = require("../Middleware/RequestId");
const requestLogger = require("../Middleware/RequestLogger");
app.use(requestId);
app.use(requestLogger);

// 4. Body Parsers - Reading data from body into req.body
app.use(
  express.json({
    limit: "1mb", // Increased to support base64-encoded signatures from react-native-signature-canvas
    // Webhooks signed over the exact request bytes (YagoutPay HMAC) need the
    // raw body; parsing it again would change whitespace and key order.
    verify: (req, res, buf) => {
      if (buf && buf.length) {
        req.rawBody = buf;
      }
    },
  }),
);
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

// 5. Data Sanitization - Handled by Joi and Helmet

// --- SCANNER / BOT BLOCK ---
// Rejects common vulnerability scanner paths (wp-admin, .env, phpinfo, etc.)
// before they hit routes or loggers — reduces noise and attack surface.
const scannerBlock = require("../Middleware/ScannerBlock");
app.use(scannerBlock);

// --- ROUTES ---

// Uploaded files are private (compliance documents, licences, signatures).
// Do NOT serve this directory with a bare express.static(): that made every
// file readable by anyone who knew the URL (CWE-306). The guard accepts a
// signed, expiring URL or a valid authenticated session.
const { verifyUploadAccess } = require("../Middleware/VerifyUploadAccess");
app.use(
  "/uploads",
  verifyUploadAccess,
  express.static(path.join(__dirname, "../uploads"), {
    setHeaders: (res) => {
      // Responses can be user-specific, so never let a shared proxy cache them.
      res.setHeader("Cache-Control", "private, max-age=300");
    },
  }),
);
app.use("/Assets", express.static(path.join(__dirname, "../Assets")));

// API Documentation - Swagger UI.
// Public API docs are an info-leak surface: only exposed outside production
// (or when ENABLE_SWAGGER=true is explicitly set in the deployed env).
const Config = require("../Utils/Config");
if (Config.NODE_ENV !== "production" || process.env.ENABLE_SWAGGER === "true") {
  app.use(
    "/api-docs",
    swaggerUi.serve,
    swaggerUi.setup(swaggerDocument, {
      explorer: true,
      swaggerOptions: {
        docExpansion: "none",
        filter: true,
        showRequestDuration: true,
      },
    }),
  );
}

// CWE-862: one DB-backed authorization gate for the whole `/api/admin/*`
// surface. Mounted before the router so every current and future admin route is
// covered by default instead of relying on each route remembering its guard.
const {
  verifyPlatformAdminAccess,
} = require("../Middleware/VerifyPlatformAdminAccess");
app.use("/api/admin", verifyPlatformAdminAccess);

// API Routes - Protected by API Key
// app.use("/", apiKeyAuth, Routes);
app.use("/", Routes);
// --- HEALTH & CRASH CHECKS ---

// Health Check endpoint
app.get("/", (req, res) => {
  res.json({ message: "Server is running" });
});

// Crash test endpoint
// app.get("/crash", () => {
//   process.exit(1); // Non-zero exit = crash (PM2 WILL restart)
// });

// 7. Global Error Handler
const globalErrorHandler = require("../Middleware/GlobalErrorHandler");

app.use(globalErrorHandler);

module.exports = app;
