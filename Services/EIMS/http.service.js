"use strict";

const axios = require("axios");
const config = require("../../Config/eims.config");

const client = axios.create({
  timeout: config.timeoutMs,
  validateStatus: () => true,
  headers: {
    "Content-Type": "application/json",
    Accept: "application/json",
  },
});

const postJson = async (url, body, headers = {}) => {
  const response = await client.post(url, body, { headers });
  return {
    status: response.status,
    data: response.data,
    headers: response.headers,
  };
};

const getJson = async (url, headers = {}) => {
  const response = await client.get(url, { headers });
  return {
    status: response.status,
    data: response.data,
    headers: response.headers,
  };
};

module.exports = { postJson, getJson };
