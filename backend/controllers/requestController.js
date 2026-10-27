const { pool } = require('../config/db');
const { resolveCaller } = require('../middleware/auth');

function formatRequest(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: 'REQ-' + row.id,
    materialId: row.material_id,
    materialCode: 'MAT-' + row.material_id,
    title: row.material_title || 'Educational Material',
    purpose: row.material_purpose || 'Reuse',
    category: row.material_category || 'Study Notes',
    condition: row.material_condition || 'Good',
    quantity: String(row.material_quantity || '1'),
    subject: row.material_subject || 'General Studies',
    city: row.material_city || row.owner_city || '',
    area: row.material_area || row.owner_area || '',
    description: row.material_description || '',
    image: '',
    owner: {
      id: row.owner_id,
      name: row.owner_name || 'Academic Scholar',
      fullName: row.owner_name || 'Academic Scholar',
      email: row.owner_email || '',
      role: row.owner_role || 'Student',
      city: row.owner_city || '',
      area: row.owner_area || ''
    },
    requester: {
      id: row.requester_id,
      name: row.requester_name || 'Community Member',
      fullName: row.requester_name || 'Community Member',
      email: row.requester_email || '',
      role: row.requester_role || 'Student',
      city: row.requester_city || '',
      area: row.requester_area || '',
      phone: row.requester_phone || null
    },
    reason: row.reason,
    handover: row.handover_method,
    status: row.status || 'pending',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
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
    role: 'Student',
    city: 'Madurai',
    area: 'General'
  };
}

/**
 * List requests
 * @route GET /api/requests
 */
const getRequests = async (req, res) => {
  try {
    const { requesterEmail, ownerEmail, materialId, status } = req.query;

    let query = `
      SELECT mr.*,
             m.title as material_title,
             m.purpose as material_purpose,
             m.category as material_category,
             m.material_condition as material_condition,
             m.quantity as material_quantity,
             m.subject as material_subject,
             m.city as material_city,
             m.area as material_area,
             m.description as material_description,
             m.status as material_status,
             req_u.full_name as requester_name,
             req_u.email as requester_email,
             req_u.role as requester_role,
             req_u.city as requester_city,
             req_u.area as requester_area,
             req_u.phone as requester_phone,
             own_u.full_name as owner_name,
             own_u.email as owner_email,
             own_u.role as owner_role,
             own_u.city as owner_city,
             own_u.area as owner_area
      FROM material_requests mr
      JOIN materials m ON mr.material_id = m.id
      JOIN users req_u ON mr.requester_id = req_u.id
      JOIN users own_u ON mr.owner_id = own_u.id
      WHERE 1=1
    `;
    const params = [];

    if (requesterEmail) {
      query += ' AND req_u.email = ?';
      params.push(requesterEmail.trim().toLowerCase());
    }

    if (ownerEmail) {
      query += ' AND own_u.email = ?';
      params.push(ownerEmail.trim().toLowerCase());
    }

    if (materialId) {
      const numMatId = Number(String(materialId).replace(/^MAT-/i, ''));
      if (!isNaN(numMatId)) {
        query += ' AND mr.material_id = ?';
        params.push(numMatId);
      }
    }

    if (status && status.toLowerCase() !== 'all') {
      query += ' AND mr.status = ?';
      params.push(status.toLowerCase());
    }

    query += ' ORDER BY mr.created_at DESC';

    const [rows] = await pool.query(query, params);
    const requests = rows.map(formatRequest);

    return res.status(200).json({
      success: true,
      count: requests.length,
      requests
    });
  } catch (err) {
    console.error('getRequests error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error retrieving requests.' });
  }
};

/**
 * Create a material request
 * @route POST /api/requests
 */
const createRequest = async (req, res) => {
  try {
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const { materialId, reason, handover } = req.body;

    if (!materialId || !reason || !handover) {
      return res.status(400).json({
        success: false,
        message: 'Please provide materialId, reason, and handover method.'
      });
    }

    const numMatId = Number(String(materialId).replace(/^MAT-/i, ''));
    if (isNaN(numMatId) || numMatId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid material ID.' });
    }

    // Fetch material and verify availability
    const [matRows] = await pool.query('SELECT * FROM materials WHERE id = ?', [numMatId]);
    if (matRows.length === 0) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    const material = matRows[0];
    if (material.status === 'Completed' || material.status === 'De-listed') {
      return res.status(400).json({
        success: false,
        message: `This material is currently ${material.status} and cannot be requested.`
      });
    }

    // Resolve requester strictly from verified token
    const requester = await resolveUser(caller.email);
    if (!requester) {
      return res.status(401).json({ success: false, message: 'Valid requester identification required.' });
    }

    // Check ownership rule
    if (material.user_id === requester.id) {
      return res.status(400).json({
        success: false,
        message: 'You cannot request your own listed material.'
      });
    }

    // Check for existing active request by this requester for this material
    const [existingActive] = await pool.query(
      "SELECT id, status FROM material_requests WHERE material_id = ? AND requester_id = ? AND status IN ('pending', 'accepted')",
      [numMatId, requester.id]
    );
    if (existingActive.length > 0) {
      return res.status(409).json({
        success: false,
        message: 'You already have an active request for this material.'
      });
    }

    // Insert request
    const [result] = await pool.query(
      `INSERT INTO material_requests (material_id, requester_id, owner_id, reason, handover_method, status)
       VALUES (?, ?, ?, ?, ?, 'pending')`,
      [
        numMatId,
        requester.id,
        material.user_id,
        reason.trim(),
        handover.trim()
      ]
    );

    const newRequestId = result.insertId;

    // Increment request count on material
    await pool.query('UPDATE materials SET requests_count = requests_count + 1 WHERE id = ?', [numMatId]);

    // Send notification to owner in notifications table
    await pool.query(
      `INSERT INTO notifications (user_id, type, title, message, related_request_id, is_read)
       VALUES (?, 'new_request', ?, ?, ?, FALSE)`,
      [
        material.user_id,
        `New request for ${material.title}`,
        `${requester.full_name} submitted a request for your listing "${material.title}".`,
        newRequestId
      ]
    );

    // Fetch and return complete request object
    const [createdRows] = await pool.query(`
      SELECT mr.*,
             m.title as material_title,
             m.purpose as material_purpose,
             m.category as material_category,
             m.material_condition as material_condition,
             m.quantity as material_quantity,
             m.subject as material_subject,
             m.city as material_city,
             m.area as material_area,
             m.description as material_description,
             m.status as material_status,
             req_u.full_name as requester_name,
             req_u.email as requester_email,
             req_u.role as requester_role,
             req_u.city as requester_city,
             req_u.area as requester_area,
             req_u.phone as requester_phone,
             own_u.full_name as owner_name,
             own_u.email as owner_email,
             own_u.role as owner_role,
             own_u.city as owner_city,
             own_u.area as owner_area
      FROM material_requests mr
      JOIN materials m ON mr.material_id = m.id
      JOIN users req_u ON mr.requester_id = req_u.id
      JOIN users own_u ON mr.owner_id = own_u.id
      WHERE mr.id = ?
    `, [newRequestId]);

    return res.status(201).json({
      success: true,
      message: 'Request submitted successfully.',
      request: formatRequest(createdRows[0])
    });
  } catch (err) {
    console.error('createRequest error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error creating request.' });
  }
};

/**
 * Update request status (accept, reject, complete, cancel)
 * @route PATCH /api/requests/:id/status
 */
const updateRequestStatus = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^REQ-/i, ''));

    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid request ID.' });
    }

    const { status } = req.body;

    const validStatuses = ['pending', 'accepted', 'rejected', 'completed', 'cancelled'];
    if (!status || !validStatuses.includes(status.toLowerCase())) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status. Allowed: ' + validStatuses.join(', ')
      });
    }

    const newStatus = status.toLowerCase();

    // Fetch existing request
    const [existing] = await pool.query(`
      SELECT mr.*,
             m.title as material_title,
             own_u.email as owner_email,
             req_u.email as requester_email
      FROM material_requests mr
      JOIN materials m ON mr.material_id = m.id
      JOIN users own_u ON mr.owner_id = own_u.id
      JOIN users req_u ON mr.requester_id = req_u.id
      WHERE mr.id = ?
    `, [numericId]);

    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Request not found.' });
    }

    const currentReq = existing[0];

    // Authenticate caller
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const callerEmail = caller.email.toLowerCase();
    const ownerEmail = (currentReq.owner_email || '').toLowerCase();
    const requesterEmail = (currentReq.requester_email || '').toLowerCase();

    // Enforce role-based state transitions
    if (newStatus === 'accepted' || newStatus === 'rejected') {
      if (callerEmail !== ownerEmail) {
        return res.status(403).json({ success: false, message: 'Only the material owner can accept or reject requests.' });
      }

      await pool.query('UPDATE material_requests SET status = ? WHERE id = ?', [newStatus, numericId]);

      if (newStatus === 'accepted') {
        // Mark material as Reserved
        await pool.query("UPDATE materials SET status = 'Reserved' WHERE id = ?", [currentReq.material_id]);

        // Notify requester
        await pool.query(
          `INSERT INTO notifications (user_id, type, title, message, related_request_id, is_read)
           VALUES (?, 'request_accepted', ?, ?, ?, FALSE)`,
          [
            currentReq.requester_id,
            `Your request for ${currentReq.material_title} was accepted!`,
            `The listing owner accepted your request. Handover method: ${currentReq.handover_method}.`,
            numericId
          ]
        );
      }
    } else if (newStatus === 'completed') {
      if (callerEmail !== ownerEmail && callerEmail !== requesterEmail) {
        return res.status(403).json({
          success: false,
          message: 'Unauthorized. Only the material owner or requester can complete this request.'
        });
      }

      await pool.query('UPDATE material_requests SET status = ? WHERE id = ?', [newStatus, numericId]);
      await pool.query("UPDATE materials SET status = 'Completed' WHERE id = ?", [currentReq.material_id]);
    } else if (newStatus === 'cancelled') {
      if (callerEmail !== ownerEmail && callerEmail !== requesterEmail) {
        return res.status(403).json({ success: false, message: 'Unauthorized to cancel this request.' });
      }

      await pool.query('UPDATE material_requests SET status = ? WHERE id = ?', [newStatus, numericId]);

      // Safe restoration: only restore material to Available if no OTHER accepted request exists
      const [otherAccepted] = await pool.query(
        "SELECT id FROM material_requests WHERE material_id = ? AND status = 'accepted' AND id != ?",
        [currentReq.material_id, numericId]
      );

      if (otherAccepted.length === 0) {
        await pool.query("UPDATE materials SET status = 'Available' WHERE id = ? AND status = 'Reserved'", [currentReq.material_id]);
      }
    }

    return res.status(200).json({
      success: true,
      message: `Request status updated to ${newStatus}.`,
      status: newStatus
    });
  } catch (err) {
    console.error('updateRequestStatus error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error updating request status.' });
  }
};

module.exports = {
  getRequests,
  createRequest,
  updateRequestStatus
};
