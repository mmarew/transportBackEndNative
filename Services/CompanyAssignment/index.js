"use strict";

const assignmentCreate = require("./assignmentCreate.service");
const assignmentRead = require("./assignmentRead.service");
const assignmentUpdate = require("./assignmentUpdate.service");
const assignmentAuto = require("./assignmentAuto.service");
const assignmentDelete = require("./assignmentDelete.service");
const assignmentReplace = require("./assignmentReplace.service");

module.exports = {
  createAssignment: assignmentCreate.createAssignment,
  createBulkAssignments: assignmentCreate.createBulkAssignments,
  getAssignments: assignmentRead.getAssignments,
  getDriverExitAssignments: assignmentRead.getDriverExitAssignments,
  getAssignmentCounts: assignmentRead.getAssignmentCounts,
  updateAssignmentStatus: assignmentUpdate.updateAssignmentStatus,
  markDriverExitAsSeen: assignmentUpdate.markDriverExitAsSeen,
  markAllDriverExitAsSeen: assignmentUpdate.markAllDriverExitAsSeen,
  autoAssignBatch: assignmentAuto.autoAssignBatch,
  deleteAssignment: assignmentDelete.deleteAssignment,
  replaceAssignment: assignmentReplace.replaceAssignment,
  getAssignmentAvailability: require("./assignmentAvailability.service").getAssignmentAvailability,
};
