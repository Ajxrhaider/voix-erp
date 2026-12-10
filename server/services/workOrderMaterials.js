/**
 * work Order Materials
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
function parseWholeQuantity(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN;
}

function failure(status, message, code) {
  return { ok: false, status, message, code };
}

export function normalizeLeftoverMaterials(value) {
  if (!Array.isArray(value)) {
    return failure(400, 'Leftover materials must be submitted as a list.', 'invalidList');
  }

  const totals = new Map();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return failure(400, 'Each leftover material needs an inventory item and quantity.', 'invalidItem');
    }
    const itemId = typeof item.itemId === 'string' ? item.itemId.trim() : '';
    const quantity = parseWholeQuantity(item.qty);
    if (!itemId) {
      return failure(400, 'Select an inventory item for every leftover material.', 'missingItemId');
    }
    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      return failure(400, 'Leftover material quantities must be whole numbers between zero and the supported limit.', 'invalidQuantity');
    }
    const total = (totals.get(itemId) || 0) + quantity;
    if (!Number.isSafeInteger(total)) {
      return failure(400, 'Combined leftover quantities exceed the supported limit.', 'invalidTotal');
    }
    totals.set(itemId, total);
  }

  return {
    ok: true,
    items: [...totals].map(([itemId, qty]) => ({ itemId, qty }))
  };
}

export function canonicalizeLeftoverMaterials(db, materials) {
  const canonical = [];
  for (const { itemId, qty } of materials) {
    const inventoryItem = db.prepare('SELECT item_name FROM inventory WHERE id = ?').get(itemId);
    if (!inventoryItem) {
      return failure(400, `Inventory item ${itemId} was not found.`, 'invalidInventoryItem');
    }
    canonical.push({ itemId, itemName: inventoryItem.item_name, qty });
  }
  return { ok: true, items: canonical };
}

export function reconcileWorkOrderMaterials(db, workOrder, leftovers, returnToInventory) {
  let assignedMaterials;
  try {
    assignedMaterials = JSON.parse(workOrder.assigned_materials || '[]');
  } catch {
    return failure(409, 'The work order has invalid issued-material records. Verify its inventory allocations before returning stock.', 'invalidAllocation');
  }
  if (!Array.isArray(assignedMaterials)) {
    return failure(409, 'The work order has invalid issued-material records. Verify its inventory allocations before returning stock.', 'invalidAllocation');
  }

  const issuedTotals = new Map();
  for (const material of assignedMaterials) {
    const itemId = typeof material?.itemId === 'string' ? material.itemId.trim() : '';
    const quantity = parseWholeQuantity(material?.qty);
    if (!itemId || !Number.isSafeInteger(quantity) || quantity < 0) {
      return failure(409, 'The work order has invalid issued-material records. Verify its inventory allocations before returning stock.', 'invalidAllocation');
    }
    const total = (issuedTotals.get(itemId) || 0) + quantity;
    if (!Number.isSafeInteger(total)) {
      return failure(409, 'The work order has invalid issued-material records. Verify its inventory allocations before returning stock.', 'invalidAllocation');
    }
    issuedTotals.set(itemId, total);
  }

  const itemsToReturn = [];
  for (const leftover of leftovers) {
    if (!issuedTotals.has(leftover.itemId)) {
      return failure(409, `Inventory item ${leftover.itemId} was not issued to this work order.`, 'unissuedItem');
    }
    const issuedQuantity = issuedTotals.get(leftover.itemId);
    if (leftover.qty > issuedQuantity) {
      return failure(409, `Cannot return ${leftover.qty} unit(s) of ${leftover.itemId}; only ${issuedQuantity} were issued to this work order.`, 'excessReturn');
    }
    if (returnToInventory && leftover.qty > 0) {
      const stock = db.prepare('SELECT qty FROM inventory WHERE id = ?').get(leftover.itemId);
      const currentStock = Number(stock?.qty);
      if (!stock) {
        return failure(400, `Inventory item ${leftover.itemId} was not found.`, 'invalidInventoryItem');
      }
      if (!Number.isSafeInteger(currentStock) || currentStock < 0
        || !Number.isSafeInteger(currentStock + leftover.qty)) {
        return failure(409, `Returning ${leftover.qty} unit(s) of ${leftover.itemId} would exceed the supported stock quantity.`, 'inventoryOverflow');
      }
      itemsToReturn.push(leftover);
    }
  }

  const canonical = canonicalizeLeftoverMaterials(db, leftovers);
  if (!canonical.ok) return canonical;

  for (const item of itemsToReturn) {
    db.prepare('UPDATE inventory SET qty = qty + ?, last_updated = CURRENT_TIMESTAMP WHERE id = ?')
      .run(item.qty, item.itemId);
  }
  return { ok: true, items: canonical.items };
}
