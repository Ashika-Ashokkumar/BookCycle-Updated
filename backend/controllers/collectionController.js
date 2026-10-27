const { pool } = require('../config/db');
const { resolveCaller } = require('../middleware/auth');

function formatCollection(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: 'creq_' + row.id,
    materialId: row.material_id,
    materialTitle: row.material_title || 'Recyclable Educational Material',
    materialCategory: row.material_category || 'Loose Papers',
    materialQuantity: String(row.material_quantity || '1'),
    materialCondition: row.material_condition || 'Recyclable',
    materialPurpose: 'Recycle',
    materialCity: row.material_city || '',
    recycler: {
      id: row.recycler_id,
      bizName: row.recycler_name || 'Cauvery Paper Reclamation & Print',
      contactPerson: row.recycler_contact || 'Sundaram K.',
      mobileNumber: row.recycler_phone || '',
      email: row.recycler_email || '',
      businessType: row.recycler_type || 'Paper Recycling',
      city: row.recycler_city || 'Madurai',
      area: row.recycler_area || 'Simmakkal',
      address: row.recycler_address || ''
    },
    materialOwner: {
      id: row.owner_id,
      name: row.owner_name || 'Listing Owner',
      fullName: row.owner_name || 'Listing Owner',
      email: row.owner_email || '',
      role: row.owner_role || 'Student',
      city: row.owner_city || '',
      area: row.owner_area || ''
    },
    scheduledDate: row.scheduled_date ? new Date(row.scheduled_date).toISOString().slice(0, 10) : null,
    scheduledTime: row.scheduled_time || null,
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
    status: row.status || 'Pending',
    initiatedBy: 'owner',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
  };
}

async function resolveRecycler(email, bizName) {
  const trimmedEmail = (email || '').trim().toLowerCase();
  if (trimmedEmail) {
    const [rows] = await pool.query('SELECT * FROM recyclers WHERE email = ?', [trimmedEmail]);
    if (rows.length > 0) return rows[0];
  }
  // Auto-provision recycler record to satisfy foreign key
  const name = bizName ? bizName.trim() : 'Cauvery Paper Reclamation & Print';
  const recEmail = trimmedEmail || `recycler_${Date.now()}@bookcycle.org`;
  const [insert] = await pool.query(
    `INSERT INTO recyclers (business_name, contact_person, phone, email, business_type, city, area, address, password_hash, status)
     VALUES (?, 'Sundaram K.', '+91 98421 77321', ?, 'Paper & Cardboard', 'Madurai', 'Simmakkal', '14 North Veli Street, Simmakkal', 'supabase_managed', 'Approved')`,
    [name, recEmail]
  );
  return {
    id: insert.insertId,
    business_name: name,
    email: recEmail,
    contact_person: 'Sundaram K.',
    phone: '+91 98421 77321'
  };
}

async function resolveUser(email) {
  if (!email) return null;
  const trimmed = email.trim().toLowerCase();
  const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [trimmed]);
  if (rows.length > 0) return rows[0];
  const [insert] = await pool.query(
    `INSERT INTO users (full_name, email, password_hash, role, city, area, status)
     VALUES (?, ?, 'supabase_managed', 'Student', 'Madurai', 'General', 'Active')`,
    [trimmed.split('@')[0], trimmed]
  );
  return {
    id: insert.insertId,
    full_name: trimmed.split('@')[0],
    email: trimmed,
    role: 'Student'
  };
}

/**
 * List collection requests
 * @route GET /api/collections
 */
const getCollections = async (req, res) => {
  try {
    const { recyclerEmail, ownerEmail, status } = req.query;

    let query = `
      SELECT cr.*,
             m.title as material_title,
             m.category as material_category,
             m.quantity as material_quantity,
             m.material_condition as material_condition,
             m.city as material_city,
             rec.business_name as recycler_name,
             rec.contact_person as recycler_contact,
             rec.phone as recycler_phone,
             rec.email as recycler_email,
             rec.business_type as recycler_type,
             rec.city as recycler_city,
             rec.area as recycler_area,
             rec.address as recycler_address,
             own.full_name as owner_name,
             own.email as owner_email,
             own.role as owner_role,
             own.city as owner_city,
             own.area as owner_area
      FROM collection_requests cr
      JOIN materials m ON cr.material_id = m.id
      JOIN recyclers rec ON cr.recycler_id = rec.id
      JOIN users own ON cr.owner_id = own.id
      WHERE 1=1
    `;
    const params = [];

    if (recyclerEmail) {
      query += ' AND rec.email = ?';
      params.push(recyclerEmail.trim().toLowerCase());
    }

    if (ownerEmail) {
      query += ' AND own.email = ?';
      params.push(ownerEmail.trim().toLowerCase());
    }

    if (status && status.toLowerCase() !== 'all') {
      query += ' AND cr.status = ?';
      params.push(status);
    }

    query += ' ORDER BY cr.created_at DESC';

    const [rows] = await pool.query(query, params);
    const collections = rows.map(formatCollection);

    return res.status(200).json({
      success: true,
      count: collections.length,
      collections
    });
  } catch (err) {
    console.error('getCollections error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error retrieving collections.' });
  }
};

/**
 * Create a collection request
 * @route POST /api/collections
 */
const createCollection = async (req, res) => {
  try {
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const { materialId, recyclerEmail, recyclerName, scheduledDate, scheduledTime } = req.body;

    if (!materialId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide materialId.'
      });
    }

    const numMatId = Number(String(materialId).replace(/^MAT-/i, ''));
    if (isNaN(numMatId) || numMatId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid material ID.' });
    }

    // Verify material exists
    const [matRows] = await pool.query('SELECT id, user_id FROM materials WHERE id = ?', [numMatId]);
    if (matRows.length === 0) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    const recycler = await resolveRecycler(recyclerEmail, recyclerName);
    const owner = await resolveUser(caller.email);
    if (!owner) {
      return res.status(401).json({ success: false, message: 'Valid owner identification required.' });
    }

    const [result] = await pool.query(
      `INSERT INTO collection_requests
         (material_id, recycler_id, owner_id, scheduled_date, scheduled_time, status)
       VALUES (?, ?, ?, ?, ?, 'Pending')`,
      [
        numMatId,
        recycler.id,
        owner.id,
        scheduledDate ? new Date(scheduledDate) : null,
        scheduledTime ? String(scheduledTime).trim() : null
      ]
    );

    const newId = result.insertId;

    // Fetch complete object
    const [rows] = await pool.query(`
      SELECT cr.*,
             m.title as material_title,
             m.category as material_category,
             m.quantity as material_quantity,
             m.material_condition as material_condition,
             m.city as material_city,
             rec.business_name as recycler_name,
             rec.contact_person as recycler_contact,
             rec.phone as recycler_phone,
             rec.email as recycler_email,
             rec.business_type as recycler_type,
             rec.city as recycler_city,
             rec.area as recycler_area,
             rec.address as recycler_address,
             own.full_name as owner_name,
             own.email as owner_email,
             own.role as owner_role,
             own.city as owner_city,
             own.area as owner_area
      FROM collection_requests cr
      JOIN materials m ON cr.material_id = m.id
      JOIN recyclers rec ON cr.recycler_id = rec.id
      JOIN users own ON cr.owner_id = own.id
      WHERE cr.id = ?
    `, [newId]);

    return res.status(201).json({
      success: true,
      message: 'Collection request sent to recycler.',
      collection: formatCollection(rows[0])
    });
  } catch (err) {
    console.error('createCollection error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error creating collection request.' });
  }
};

/**
 * Update collection request status
 * @route PATCH /api/collections/:id/status
 */
const updateCollectionStatus = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^creq_/i, ''));

    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid collection request ID.' });
    }

    const { status } = req.body;

    const validStatuses = ['Pending', 'Accepted', 'Scheduled', 'Completed', 'Rejected', 'Cancelled'];
    if (!status || !validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status. Allowed: ' + validStatuses.join(', ')
      });
    }

    const [existing] = await pool.query(`
      SELECT cr.*,
             own.email as owner_email,
             rec.email as recycler_email
      FROM collection_requests cr
      JOIN users own ON cr.owner_id = own.id
      JOIN recyclers rec ON cr.recycler_id = rec.id
      WHERE cr.id = ?
    `, [numericId]);

    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Collection request not found.' });
    }

    const currentReq = existing[0];

    // Authenticate caller: only participating owner or recycler allowed
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const callerEmail = caller.email.toLowerCase();
    const ownerEmail = (currentReq.owner_email || '').toLowerCase();
    const recyclerEmail = (currentReq.recycler_email || '').toLowerCase();

    if (callerEmail !== ownerEmail && callerEmail !== recyclerEmail) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. Only the participating owner or recycler can update this collection request.'
      });
    }

    if (status === 'Completed') {
      await pool.query(
        'UPDATE collection_requests SET status = ?, completed_at = NOW() WHERE id = ?',
        [status, numericId]
      );
      // Mark linked material as Completed
      await pool.query("UPDATE materials SET status = 'Completed' WHERE id = ?", [currentReq.material_id]);
    } else {
      await pool.query('UPDATE collection_requests SET status = ? WHERE id = ?', [status, numericId]);
    }

    return res.status(200).json({
      success: true,
      message: `Collection status updated to ${status}.`,
      status
    });
  } catch (err) {
    console.error('updateCollectionStatus error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error updating collection status.' });
  }
};

module.exports = {
  getCollections,
  createCollection,
  updateCollectionStatus
};
