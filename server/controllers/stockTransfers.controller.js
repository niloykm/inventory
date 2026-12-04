const StockTransfer = require("../models/StockTransfer");
const Item = require("../models/Item");
const StockMovement = require("../models/StockMovement");
const { validationResult } = require("express-validator");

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

// Get all stock transfers with pagination and filtering
exports.getAllTransfers = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      search,
      status,
      from_location,
      to_location,
      start_date,
      end_date,
      sort = "-created_at",
    } = req.query;

    const query = {};

    // Search by transfer number or reference
    if (search) {
      query.$or = [
        { transfer_number: { $regex: search, $options: "i" } },
        { reference: { $regex: search, $options: "i" } },
      ];
    }

    // Filter by status
    if (status) {
      query.status = status;
    }

    // Filter by locations
    if (from_location) {
      query.from_location_id = from_location;
    }
    if (to_location) {
      query.to_location_id = to_location;
    }

    // Filter by date range
    if (start_date || end_date) {
      query.transfer_date = {};
      if (start_date) query.transfer_date.$gte = new Date(start_date);
      if (end_date) query.transfer_date.$lte = new Date(end_date);
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [transfers, total] = await Promise.all([
      StockTransfer.find(query)
        .populate("from_location_id", "name code")
        .populate("to_location_id", "name code")
        .populate("items.item_id", "name sku")
        .populate("requested_by", "full_name email")
        .populate("approved_by", "full_name email")
        .populate("received_by", "full_name email")
        .sort(sort)
        .skip(skip)
        .limit(parseInt(limit))
        .lean(),
      StockTransfer.countDocuments(query),
    ]);

    res.json({
      transfers,
      pagination: {
        current_page: parseInt(page),
        total_pages: Math.ceil(total / parseInt(limit)),
        total_items: total,
        items_per_page: parseInt(limit),
      },
    });
  } catch (error) {
    console.error("[Transfers Controller] Error getting transfers:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// Get single transfer by ID
exports.getTransferById = async (req, res) => {
  try {
    const transfer = await StockTransfer.findById(req.params.id)
      .populate("from_location_id")
      .populate("to_location_id")
      .populate("items.item_id", "name sku description")
      .populate("requested_by", "full_name email")
      .populate("approved_by", "full_name email")
      .populate("received_by", "full_name email");

    if (!transfer) {
      return res.status(404).json({ message: "Transfer not found" });
    }

    res.json(transfer);
  } catch (error) {
    console.error("[Transfers Controller] Error getting transfer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// Create new stock transfer
exports.createTransfer = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    // Validate item availability at from_location (optional - depends on your business logic)
    // For now, we'll just create the transfer

    const actorId = req.user.user_id || req.user._id;

    // Transform the request data to match the schema
    const transferData = {
      from_location_id: req.body.from_location_id,
      to_location_id: req.body.to_location_id,
      status: req.body.status || 'draft',
      requested_by: actorId,
      request_date: req.body.transfer_date ? new Date(req.body.transfer_date) : new Date(),
      expected_delivery_date: req.body.expected_delivery_date ? new Date(req.body.expected_delivery_date) : undefined,
      notes: req.body.notes,
      shipping_method: req.body.shipping_method,
      items: req.body.items.map(item => ({
        item_id: item.item_id,
        quantity_requested: item.quantity_sent, // Map quantity_sent to quantity_requested
        quantity_sent: item.quantity_sent,
        batch_number: item.batch_number,
        notes: item.notes
      }))
    };

    const transfer = new StockTransfer(transferData);

    await transfer.save();

    await transfer.populate([
      { path: "from_location_id", select: "name code" },
      { path: "to_location_id", select: "name code" },
      { path: "items.item_id", select: "name sku" },
      { path: "requested_by", select: "full_name email" },
    ]);

    res.status(201).json({
      message: "Stock transfer created successfully",
      transfer,
    });
  } catch (error) {
    console.error("[Transfers Controller] Error creating transfer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// Update transfer
exports.updateTransfer = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const transfer = await StockTransfer.findById(req.params.id);

    if (!transfer) {
      return res.status(404).json({ message: "Transfer not found" });
    }

    // Prevent editing if already received or cancelled
    if (transfer.status === "received" || transfer.status === "cancelled") {
      return res.status(400).json({
        message: `Cannot update transfer with status: ${transfer.status}`,
      });
    }

    // Transform the request data to match the schema
    const updateData = {
      from_location_id: req.body.from_location_id,
      to_location_id: req.body.to_location_id,
      status: req.body.status,
      request_date: req.body.transfer_date ? new Date(req.body.transfer_date) : undefined,
      expected_delivery_date: req.body.expected_delivery_date ? new Date(req.body.expected_delivery_date) : undefined,
      notes: req.body.notes,
      shipping_method: req.body.shipping_method,
    };

    // Only update items if provided
    if (req.body.items) {
      updateData.items = req.body.items.map(item => ({
        item_id: item.item_id,
        quantity_requested: item.quantity_sent, // Map quantity_sent to quantity_requested
        quantity_sent: item.quantity_sent,
        batch_number: item.batch_number,
        notes: item.notes
      }));
    }

    Object.assign(transfer, updateData);
    await transfer.save();

    await transfer.populate([
      { path: "from_location_id", select: "name code" },
      { path: "to_location_id", select: "name code" },
      { path: "items.item_id", select: "name sku" },
      { path: "requested_by", select: "full_name email" },
    ]);

    res.json({
      message: "Transfer updated successfully",
      transfer,
    });
  } catch (error) {
    console.error("[Transfers Controller] Error updating transfer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// Approve transfer
exports.approveTransfer = async (req, res) => {
  try {
    const actorId = req.user.user_id || req.user._id;
    const transfer = await StockTransfer.findOneAndUpdate(
      { _id: req.params.id, status: "pending" },
      {
        $set: {
          status: "approved",
          approved_by: actorId,
          approved_date: new Date(),
        },
      },
      { new: true }
    );

    if (!transfer) {
      const existing = await StockTransfer.findById(req.params.id);
      if (!existing) {
        return res.status(404).json({ message: "Transfer not found" });
      }
      return res.status(400).json({
        message: "Only pending transfers can be approved",
      });
    }

    res.json({
      message: "Transfer approved successfully",
      transfer,
    });
  } catch (error) {
    console.error("[Transfers Controller] Error approving transfer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// Ship transfer (deduct from source location)
exports.shipTransfer = async (req, res) => {
  try {
    const actorId = req.user.user_id || req.user._id;

    // Atomically claim the transfer transition so concurrent ship calls cannot double-deduct
    const previousTransfer = await StockTransfer.findOneAndUpdate(
      { _id: req.params.id, status: { $in: ["pending", "approved"] } },
      { $set: { status: "in_transit", shipped_date: new Date() } },
      { new: false }
    );

    if (!previousTransfer) {
      const existing = await StockTransfer.findById(req.params.id);
      if (!existing) {
        return res.status(404).json({ message: "Transfer not found" });
      }
      return res.status(400).json({
        message: "Only pending or approved transfers can be shipped",
      });
    }

    const deducted = [];
    const movementsToCreate = [];

    for (const transferItem of previousTransfer.items) {
      const qty = Number(transferItem.quantity_sent) || 0;
      if (qty <= 0) continue;

      const updatedItem = await applyAtomicItemQuantityDelta(
        transferItem.item_id,
        -qty
      );

      if (!updatedItem) {
        // Roll back previously deducted items and restore transfer status
        for (const prev of deducted) {
          await applyAtomicItemQuantityDelta(prev.itemId, prev.qty);
        }
        await StockTransfer.findByIdAndUpdate(previousTransfer._id, {
          $set: { status: previousTransfer.status, shipped_date: null },
        });
        const itemDoc = await Item.findById(transferItem.item_id);
        return res.status(400).json({
          message: itemDoc
            ? `Insufficient quantity for item: ${itemDoc.name}`
            : "Item not found in transfer",
        });
      }

      deducted.push({ itemId: updatedItem._id, qty });
      movementsToCreate.push({
        item_id: updatedItem._id,
        movement_type: "transfer_out",
        quantity: qty,
        from_location_id: previousTransfer.from_location_id,
        to_location_id: previousTransfer.to_location_id,
        reference_type: "transfer",
        reference_id: previousTransfer._id,
        reference_number: previousTransfer.transfer_number,
        performed_by: actorId,
        notes: `Transfer shipped: ${previousTransfer.transfer_number}`,
        balance_after: updatedItem.quantity,
      });
    }

    if (movementsToCreate.length > 0) {
      await StockMovement.insertMany(movementsToCreate);
    }

    const transfer = await StockTransfer.findById(previousTransfer._id);

    res.json({
      message: "Transfer shipped successfully",
      transfer,
    });
  } catch (error) {
    console.error("[Transfers Controller] Error shipping transfer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// Receive transfer (add to destination location)
exports.receiveTransfer = async (req, res) => {
  try {
    const actorId = req.user.user_id || req.user._id;
    const { received_items, received_date, notes } = req.body;

    // Atomically claim the in_transit transfer so concurrent receive calls cannot double-increment
    const transfer = await StockTransfer.findOneAndUpdate(
      { _id: req.params.id, status: "in_transit" },
      {
        $set: {
          status: "received",
          received_by: actorId,
          received_date: received_date || new Date(),
        },
      },
      { new: true }
    );

    if (!transfer) {
      const existing = await StockTransfer.findById(req.params.id);
      if (!existing) {
        return res.status(404).json({ message: "Transfer not found" });
      }
      return res.status(400).json({
        message: "Only in-transit transfers can be received",
      });
    }

    // If no received_items provided, auto-receive all sent items
    const itemsToReceive =
      received_items ||
      transfer.items.map((item) => ({
        item_id: item.item_id,
        quantity_received: item.quantity_sent,
      }));

    // Update received quantities and add to destination inventory atomically
    for (const receivedItem of itemsToReceive) {
      const transferItem = transfer.items.find(
        (item) => item.item_id.toString() === String(receivedItem.item_id)
      );

      if (!transferItem) {
        continue;
      }

      const quantityToReceive = Number(receivedItem.quantity_received) || 0;
      transferItem.quantity_received = quantityToReceive;

      if (quantityToReceive > 0) {
        const updatedItem = await applyAtomicItemQuantityDelta(
          receivedItem.item_id,
          quantityToReceive
        );
        if (updatedItem) {
          await StockMovement.create({
            item_id: updatedItem._id,
            movement_type: "transfer_in",
            quantity: quantityToReceive,
            from_location_id: transfer.from_location_id,
            to_location_id: transfer.to_location_id,
            reference_type: "transfer",
            reference_id: transfer._id,
            reference_number: transfer.transfer_number,
            performed_by: actorId,
            notes: `Transfer received: ${transfer.transfer_number}`,
            balance_after: updatedItem.quantity,
          });
        }
      }
    }

    if (notes) transfer.notes = (transfer.notes || "") + "\n" + notes;
    await transfer.save();

    res.json({
      message: "Transfer received successfully",
      transfer,
    });
  } catch (error) {
    console.error("[Transfers Controller] Error receiving transfer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// Cancel transfer
exports.cancelTransfer = async (req, res) => {
  try {
    const actorId = req.user.user_id || req.user._id;

    // Atomically transition to cancelled so concurrent cancels cannot double-return stock
    const previousTransfer = await StockTransfer.findOneAndUpdate(
      { _id: req.params.id, status: { $nin: ["received", "cancelled"] } },
      { $set: { status: "cancelled" } },
      { new: false }
    );

    if (!previousTransfer) {
      const existing = await StockTransfer.findById(req.params.id);
      if (!existing) {
        return res.status(404).json({ message: "Transfer not found" });
      }
      if (existing.status === "received") {
        return res.status(400).json({
          message: "Cannot cancel a received transfer",
        });
      }
      return res.status(400).json({
        message: "Transfer is already cancelled",
      });
    }

    // If already shipped, atomically return items to source location
    if (previousTransfer.status === "in_transit") {
      for (const transferItem of previousTransfer.items) {
        const qty = Number(transferItem.quantity_sent) || 0;
        if (qty <= 0) continue;

        const updatedItem = await applyAtomicItemQuantityDelta(
          transferItem.item_id,
          qty
        );
        if (updatedItem) {
          await StockMovement.create({
            item_id: updatedItem._id,
            movement_type: "transfer_in",
            quantity: qty,
            from_location_id: previousTransfer.to_location_id,
            to_location_id: previousTransfer.from_location_id,
            reference_type: "transfer",
            reference_id: previousTransfer._id,
            reference_number: previousTransfer.transfer_number,
            performed_by: actorId,
            notes: `Transfer cancelled, items returned: ${previousTransfer.transfer_number}`,
            balance_after: updatedItem.quantity,
          });
        }
      }
    }

    const transfer = await StockTransfer.findById(previousTransfer._id);
    if (req.body.notes) {
      transfer.notes =
        (transfer.notes || "") + "\nCancellation: " + req.body.notes;
      await transfer.save();
    }

    res.json({
      message: "Transfer cancelled successfully",
      transfer,
    });
  } catch (error) {
    console.error("[Transfers Controller] Error cancelling transfer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// Get transfer statistics
exports.getTransferStats = async (req, res) => {
  try {
    const [total, pending, approved, inTransit, received, cancelled] =
      await Promise.all([
        StockTransfer.countDocuments(),
        StockTransfer.countDocuments({ status: "pending" }),
        StockTransfer.countDocuments({ status: "approved" }),
        StockTransfer.countDocuments({ status: "in_transit" }),
        StockTransfer.countDocuments({ status: "received" }),
        StockTransfer.countDocuments({ status: "cancelled" }),
      ]);

    res.json({
      stats: {
        total,
        pending,
        approved,
        in_transit: inTransit,
        received,
        cancelled,
      },
    });
  } catch (error) {
    console.error("[Transfers Controller] Error getting stats:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// Delete transfer
exports.deleteTransfer = async (req, res) => {
  try {
    const transfer = await StockTransfer.findById(req.params.id);

    if (!transfer) {
      return res.status(404).json({ message: "Transfer not found" });
    }

    // Prevent deletion if transfer is already received or in transit
    if (transfer.status === "received" || transfer.status === "in_transit") {
      return res.status(400).json({
        message: `Cannot delete transfer with status: ${transfer.status}`,
      });
    }

    await StockTransfer.findByIdAndDelete(req.params.id);

    res.json({
      message: "Transfer deleted successfully",
    });
  } catch (error) {
    console.error("[Transfers Controller] Error deleting transfer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};
