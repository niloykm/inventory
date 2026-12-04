const ProductAssignment = require("../models/ProductAssignment");
const { Item, User } = require("../models");
const { paginatedQuery } = require("../utils/queryHelpers");

const applyAtomicItemQuantityDelta = async (itemId, delta) => {
  const filter =
    delta < 0
      ? { _id: itemId, quantity: { $gte: Math.abs(delta) } }
      : { _id: itemId };

  return Item.findOneAndUpdate(
    filter,
    [
      {
        $set: {
          quantity: { $add: ["$quantity", delta] },
          available_quantity: {
            $max: [
              0,
              {
                $subtract: [
                  { $add: ["$quantity", delta] },
                  { $ifNull: ["$reserved_quantity", 0] },
                ],
              },
            ],
          },
        },
      },
    ],
    { new: true }
  );
};

// Get all product assignments with pagination and filters
exports.getAllAssignments = async (req, res) => {
  try {
    // Clean the query to remove cache-busting parameters
    const cleanQuery = { ...req.query };
    delete cleanQuery._t;
    delete cleanQuery._;

    const result = await paginatedQuery(
      ProductAssignment,
      cleanQuery,
      [
        "purpose",
        "issue_remarks",
        "return_remarks",
        "serial_number",
        "asset_tag",
      ],
      [
        "item_id",
        "employee_id",
        "issued_by",
        "assigned_location",
        "return_acknowledgment.received_by",
      ]
    );

    res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error("Get assignments error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get product assignments",
      error: error.message,
    });
  }
};

// Get single assignment
exports.getAssignmentById = async (req, res) => {
  try {
    const assignment = await ProductAssignment.findById(req.params.id)
      .populate("item_id")
      .populate("employee_id", "username email role")
      .populate("issued_by", "username email")
      .populate("assigned_location")
      .populate("return_acknowledgment.received_by", "username")
      .populate("history.performed_by", "username");

    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found",
      });
    }

    res.json({
      success: true,
      data: assignment,
    });
  } catch (error) {
    console.error("Get assignment error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get assignment",
      error: error.message,
    });
  }
};

// Create new assignment
exports.createAssignment = async (req, res) => {
  try {
    const {
      item_id,
      employee_id,
      quantity,
      assigned_date,
      expected_return_date,
      purpose,
      issue_remarks,
      condition_on_issue,
      assigned_location,
      current_location,
      serial_number,
      asset_tag,
      warranty_covered,
      insurance_required,
      assigned_value,
    } = req.body;

    const numericQty = Number(quantity);
    if (!Number.isFinite(numericQty) || numericQty <= 0) {
      return res.status(400).json({
        success: false,
        message: "Quantity must be a positive number",
      });
    }

    // Verify employee exists
    const employee = await User.findById(employee_id);
    if (!employee) {
      return res.status(404).json({
        success: false,
        message: "Employee not found",
      });
    }

    // Atomically check and decrement item quantity before creating assignment
    const item = await applyAtomicItemQuantityDelta(item_id, -numericQty);
    if (!item) {
      const existingItem = await Item.findById(item_id);
      if (!existingItem) {
        return res.status(404).json({
          success: false,
          message: "Item not found",
        });
      }
      return res.status(400).json({
        success: false,
        message: `Insufficient quantity. Available: ${existingItem.quantity}, Requested: ${numericQty}`,
      });
    }

    const actorId = req.user.user_id || req.user._id;

    // Create assignment
    const assignment = new ProductAssignment({
      item_id,
      employee_id,
      issued_by: actorId,
      quantity: numericQty,
      assigned_date: assigned_date || new Date(),
      expected_return_date,
      purpose,
      issue_remarks,
      condition_on_issue: condition_on_issue || "good",
      assigned_location,
      current_location: current_location || employee.department,
      serial_number,
      asset_tag,
      warranty_covered: warranty_covered || false,
      insurance_required: insurance_required || false,
      assigned_value,
      status: "assigned",
    });

    // Add initial history entry
    assignment.addHistory(
      "Assignment Created",
      actorId,
      `Assigned ${numericQty} unit(s) of ${item.name} to ${employee.username}`,
      null,
      "assigned"
    );

    try {
      await assignment.save();
    } catch (saveError) {
      await applyAtomicItemQuantityDelta(item_id, numericQty);
      throw saveError;
    }

    // Populate before sending response
    await assignment.populate([
      { path: "item_id" },
      { path: "employee_id", select: "username email role" },
      { path: "issued_by", select: "username email" },
      { path: "assigned_location" },
    ]);

    res.status(201).json({
      success: true,
      message: "Product assigned successfully",
      data: assignment,
    });
  } catch (error) {
    console.error("Create assignment error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to create assignment",
      error: error.message,
    });
  }
};

// Update assignment
exports.updateAssignment = async (req, res) => {
  try {
    const assignment = await ProductAssignment.findById(req.params.id);

    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found",
      });
    }

    const oldStatus = assignment.status;

    // Update fields
    const allowedUpdates = [
      "expected_return_date",
      "status",
      "current_location",
      "issue_remarks",
      "return_remarks",
      "condition_on_return",
    ];

    allowedUpdates.forEach((field) => {
      if (req.body[field] !== undefined) {
        assignment[field] = req.body[field];
      }
    });

    // Add history if status changed
    if (oldStatus !== assignment.status) {
      assignment.addHistory(
        "Status Updated",
        req.user.user_id,
        `Status changed from ${oldStatus} to ${assignment.status}`,
        oldStatus,
        assignment.status
      );
    }

    await assignment.save();

    await assignment.populate([
      { path: "item_id" },
      { path: "employee_id", select: "username email role" },
      { path: "issued_by", select: "username email" },
    ]);

    res.json({
      success: true,
      message: "Assignment updated successfully",
      data: assignment,
    });
  } catch (error) {
    console.error("Update assignment error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to update assignment",
      error: error.message,
    });
  }
};

// Return product
exports.returnProduct = async (req, res) => {
  try {
    const actorId = req.user.user_id || req.user._id;
    const { condition_on_return, return_remarks, current_value } = req.body;

    // Atomically claim non-returned assignment so concurrent returns cannot double-increment stock
    const assignment = await ProductAssignment.findOneAndUpdate(
      { _id: req.params.id, status: { $ne: "returned" } },
      {
        $set: {
          actual_return_date: new Date(),
          status: "returned",
          condition_on_return,
          return_remarks,
          current_value,
          return_acknowledgment: {
            acknowledged: true,
            acknowledged_at: new Date(),
            received_by: actorId,
          },
        },
      },
      { new: true }
    );

    if (!assignment) {
      const existing = await ProductAssignment.findById(req.params.id);
      if (!existing) {
        return res.status(404).json({
          success: false,
          message: "Assignment not found",
        });
      }
      return res.status(400).json({
        success: false,
        message: "Product already returned",
      });
    }

    assignment.addHistory(
      "Product Returned",
      actorId,
      `Product returned in ${condition_on_return || "good"} condition`,
      "in_use",
      "returned"
    );

    await assignment.save();

    // Atomically return quantity to item
    const itemId = assignment.item_id?._id || assignment.item_id;
    await applyAtomicItemQuantityDelta(itemId, assignment.quantity);

    await assignment.populate([
      { path: "employee_id", select: "username email role" },
      { path: "issued_by", select: "username email" },
      { path: "return_acknowledgment.received_by", select: "username" },
    ]);

    res.json({
      success: true,
      message: "Product returned successfully",
      data: assignment,
    });
  } catch (error) {
    console.error("Return product error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to return product",
      error: error.message,
    });
  }
};

// Employee acknowledgment
exports.acknowledgeAssignment = async (req, res) => {
  try {
    const { signature, ip_address } = req.body;

    const assignment = await ProductAssignment.findById(req.params.id);

    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found",
      });
    }

    if (assignment.employee_id.toString() !== req.user.user_id) {
      return res.status(403).json({
        success: false,
        message: "Only assigned employee can acknowledge",
      });
    }

    assignment.employee_acknowledgment = {
      acknowledged: true,
      acknowledged_at: new Date(),
      signature,
      ip_address: ip_address || req.ip,
    };

    assignment.status = "in_use";

    assignment.addHistory(
      "Employee Acknowledgment",
      req.user.user_id,
      "Employee acknowledged receipt of product",
      "assigned",
      "in_use"
    );

    await assignment.save();

    res.json({
      success: true,
      message: "Assignment acknowledged successfully",
      data: assignment,
    });
  } catch (error) {
    console.error("Acknowledge assignment error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to acknowledge assignment",
      error: error.message,
    });
  }
};

// Get active assignments for an employee
exports.getEmployeeAssignments = async (req, res) => {
  try {
    const { employeeId } = req.params;

    const assignments = await ProductAssignment.find({
      employee_id: employeeId,
      status: { $in: ["assigned", "in_use"] },
    })
      .populate("item_id")
      .populate("issued_by", "username email")
      .populate("assigned_location")
      .sort({ assigned_date: -1 });

    res.json({
      success: true,
      data: assignments,
      count: assignments.length,
    });
  } catch (error) {
    console.error("Get employee assignments error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get employee assignments",
      error: error.message,
    });
  }
};

// Get overdue assignments
exports.getOverdueAssignments = async (req, res) => {
  try {
    const assignments = await ProductAssignment.find({
      status: { $in: ["assigned", "in_use"] },
      expected_return_date: { $lt: new Date() },
    })
      .populate("item_id")
      .populate("employee_id", "username email role")
      .populate("issued_by", "username email")
      .sort({ expected_return_date: 1 });

    res.json({
      success: true,
      data: assignments,
      count: assignments.length,
    });
  } catch (error) {
    console.error("Get overdue assignments error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get overdue assignments",
      error: error.message,
    });
  }
};

// Get assignment statistics
exports.getAssignmentStats = async (req, res) => {
  try {
    const [total, assigned, inUse, returned, overdue] = await Promise.all([
      ProductAssignment.countDocuments(),
      ProductAssignment.countDocuments({ status: "assigned" }),
      ProductAssignment.countDocuments({ status: "in_use" }),
      ProductAssignment.countDocuments({ status: "returned" }),
      ProductAssignment.countDocuments({
        status: { $in: ["assigned", "in_use"] },
        expected_return_date: { $lt: new Date() },
      }),
    ]);

    // Get assignments by employee
    const byEmployee = await ProductAssignment.aggregate([
      { $match: { status: { $in: ["assigned", "in_use"] } } },
      { $group: { _id: "$employee_id", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 },
    ]);

    // Populate employee details
    await ProductAssignment.populate(byEmployee, {
      path: "_id",
      select: "username email role",
    });

    res.json({
      success: true,
      stats: {
        total,
        assigned,
        inUse,
        returned,
        overdue,
        active: assigned + inUse,
        byEmployee,
      },
    });
  } catch (error) {
    console.error("Get assignment stats error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get assignment statistics",
      error: error.message,
    });
  }
};

// Delete assignment (admin only)
exports.deleteAssignment = async (req, res) => {
  try {
    const assignment = await ProductAssignment.findByIdAndDelete(req.params.id);

    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found",
      });
    }

    // If assignment was active, atomically return quantity to item
    if (assignment.status === "assigned" || assignment.status === "in_use") {
      const itemId = assignment.item_id?._id || assignment.item_id;
      await applyAtomicItemQuantityDelta(itemId, assignment.quantity);
    }

    res.json({
      success: true,
      message: "Assignment deleted successfully",
    });
  } catch (error) {
    console.error("Delete assignment error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to delete assignment",
      error: error.message,
    });
  }
};
