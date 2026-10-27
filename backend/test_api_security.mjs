import jwt from 'jsonwebtoken';
import { pool } from './config/db.js';

const BASE_URL = 'http://localhost:5000/api';
const JWT_SECRET = process.env.JWT_SECRET || 'bookcycle_secret_key_2026';

let passed = 0;
let failed = 0;
const results = [];

function assert(description, condition, actual) {
  if (condition) {
    passed++;
    results.push({ test: description, status: 'PASS', detail: actual });
    console.log(`[PASS] ${description} -> ${actual}`);
  } else {
    failed++;
    results.push({ test: description, status: 'FAIL', detail: actual });
    console.error(`[FAIL] ${description} -> ${actual}`);
  }
}

async function run() {
  console.log('--- Starting Comprehensive BookCycle Token-Based Security Verification Suite ---');

  // Load legitimate test accounts from MySQL
  const [users] = await pool.query('SELECT id, email, full_name FROM users WHERE email IN (?, ?)', [
    'ashikaa.offc07@gmail.com',
    '99240040015@klu.ac.in'
  ]);
  const owner = users.find(u => u.email === 'ashikaa.offc07@gmail.com') || users[0];
  const requester = users.find(u => u.email === '99240040015@klu.ac.in') || users[1];

  if (!owner || !requester) {
    console.error('Missing required test users in database.');
    process.exit(1);
  }

  // Create an attacker user if not existing
  let [attackerRows] = await pool.query('SELECT id, email FROM users WHERE email = ?', ['attacker@securitytest.com']);
  let attackerId;
  if (attackerRows.length === 0) {
    const [attInsert] = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, role, city, area, status)
       VALUES ('Malicious Attacker', 'attacker@securitytest.com', 'test_hash', 'Student', 'Madurai', 'General', 'Active')`
    );
    attackerId = attInsert.insertId;
  } else {
    attackerId = attackerRows[0].id;
  }

  // 1. Generate cryptographic tokens
  const ownerToken = jwt.sign({ id: owner.id, email: owner.email, role: 'Student' }, JWT_SECRET, { expiresIn: '1h' });
  const requesterToken = jwt.sign({ id: requester.id, email: requester.email, role: 'Student' }, JWT_SECRET, { expiresIn: '1h' });
  const attackerToken = jwt.sign({ id: attackerId, email: 'attacker@securitytest.com', role: 'Student' }, JWT_SECRET, { expiresIn: '1h' });
  const expiredToken = jwt.sign({ id: owner.id, email: owner.email, role: 'Student' }, JWT_SECRET, { expiresIn: -10 });
  const malformedToken = 'Bearer eyJhbGciOiJIUzI1NiJ9.corruptedpayload.invalidsignature';

  // ==========================================
  // SECTION A: MISSING & INVALID TOKEN CHECKS
  // ==========================================

  // A1. POST /api/materials without token
  const resMatNoToken = await fetch(`${BASE_URL}/materials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'No Token Listing',
      purpose: 'Donate',
      category: 'Books',
      condition: 'Good',
      quantity: 1,
      city: 'Madurai'
    })
  });
  assert('Material listing creation without token returns 401', resMatNoToken.status === 401, `HTTP ${resMatNoToken.status}`);

  // A2. POST /api/materials with expired token
  const resMatExpired = await fetch(`${BASE_URL}/materials`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${expiredToken}`
    },
    body: JSON.stringify({
      title: 'Expired Token Listing',
      purpose: 'Donate',
      category: 'Books',
      condition: 'Good',
      quantity: 1,
      city: 'Madurai'
    })
  });
  assert('Material listing creation with expired token returns 401', resMatExpired.status === 401, `HTTP ${resMatExpired.status}`);

  // A3. POST /api/materials with malformed token
  const resMatMalformed = await fetch(`${BASE_URL}/materials`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': malformedToken
    },
    body: JSON.stringify({
      title: 'Malformed Token Listing',
      purpose: 'Donate',
      category: 'Books',
      condition: 'Good',
      quantity: 1,
      city: 'Madurai'
    })
  });
  assert('Material listing creation with malformed token returns 401', resMatMalformed.status === 401, `HTTP ${resMatMalformed.status}`);

  // ==========================================
  // SECTION B: INPUT VALIDATION WITH TOKEN
  // ==========================================

  // B1. Quantity: 0
  const resQ0 = await fetch(`${BASE_URL}/materials`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({
      title: 'Quantity 0 Test',
      purpose: 'Donate',
      category: 'Books',
      condition: 'Good',
      quantity: 0,
      city: 'Madurai'
    })
  });
  assert('Material with quantity 0 returns 400', resQ0.status === 400, `HTTP ${resQ0.status}`);

  // B2. Quantity: -5
  const resQNeg = await fetch(`${BASE_URL}/materials`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({
      title: 'Quantity -5 Test',
      purpose: 'Donate',
      category: 'Books',
      condition: 'Good',
      quantity: -5,
      city: 'Madurai'
    })
  });
  assert('Material with quantity -5 returns 400', resQNeg.status === 400, `HTTP ${resQNeg.status}`);

  // B3. Quantity: 1500 (> 1000)
  const resQ1500 = await fetch(`${BASE_URL}/materials`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({
      title: 'Quantity 1500 Test',
      purpose: 'Donate',
      category: 'Books',
      condition: 'Good',
      quantity: 1500,
      city: 'Madurai'
    })
  });
  assert('Material with quantity 1500 returns 400', resQ1500.status === 400, `HTTP ${resQ1500.status}`);

  // B4. Valid Quantity (5) -> Success
  const resQValid = await fetch(`${BASE_URL}/materials`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({
      title: 'Legitimate Material by Owner',
      purpose: 'Donate',
      category: 'Books',
      condition: 'Good',
      quantity: 5,
      city: 'Madurai'
    })
  });
  const validMatData = await resQValid.json();
  const testMatId = validMatData.material?.id;
  assert('Valid material creation with Bearer token returns 201', resQValid.status === 201 && testMatId > 0, `HTTP ${resQValid.status}, ID: ${testMatId}`);

  // ==========================================
  // SECTION C: SPOOFED BODY EMAIL ATTACKS
  // ==========================================

  // C1. Attacker tries to create listing claiming victim's email in body
  const resSpoofedCreate = await fetch(`${BASE_URL}/materials`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${attackerToken}`
    },
    body: JSON.stringify({
      title: 'Spoofed Listing Attack',
      purpose: 'Donate',
      category: 'Books',
      condition: 'Good',
      quantity: 2,
      city: 'Madurai',
      ownerEmail: owner.email // Spoofed victim email in body!
    })
  });
  const spoofedData = await resSpoofedCreate.json();
  const spoofedMatOwnerId = spoofedData.material?.owner?.id;
  // Verify that the server ignored the spoofed email and bound it to attackerId
  assert(
    'Server binds listing to token caller, ignoring spoofed body ownerEmail',
    resSpoofedCreate.status === 201 && spoofedMatOwnerId === attackerId,
    `Owner ID: ${spoofedMatOwnerId} (Expected attacker ID: ${attackerId})`
  );
  if (spoofedData.material?.id) {
    await pool.query('DELETE FROM materials WHERE id = ?', [spoofedData.material.id]);
  }

  // C2. Attacker tries to update status of victim's material with victim's email in body
  const resSpoofedStatus = await fetch(`${BASE_URL}/materials/${testMatId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${attackerToken}`
    },
    body: JSON.stringify({
      status: 'Reserved',
      ownerEmail: owner.email // Spoofed victim email in body!
    })
  });
  assert(
    'Attacker cannot modify victim material status even with spoofed body email',
    resSpoofedStatus.status === 403,
    `HTTP ${resSpoofedStatus.status}`
  );

  // C3. Material status change without Bearer token returns 401
  const resStatusNoToken = await fetch(`${BASE_URL}/materials/${testMatId}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'Reserved', ownerEmail: owner.email })
  });
  assert('Material status change without token returns 401', resStatusNoToken.status === 401, `HTTP ${resStatusNoToken.status}`);

  // C4. Legitimate owner updates status with verified Bearer token -> 200
  const resOwnerStatus = await fetch(`${BASE_URL}/materials/${testMatId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({ status: 'Available' })
  });
  assert('Legitimate owner updates material status with token returns 200', resOwnerStatus.status === 200, `HTTP ${resOwnerStatus.status}`);

  // ==========================================
  // SECTION D: MATERIAL REQUEST AUTHORIZATION
  // ==========================================

  // D1. Request creation without token returns 401
  const resReqNoToken = await fetch(`${BASE_URL}/requests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      materialId: testMatId,
      reason: 'No token test',
      handover: 'Campus Library'
    })
  });
  assert('Material request creation without token returns 401', resReqNoToken.status === 401, `HTTP ${resReqNoToken.status}`);

  // D2. Legitimate requester creates request with token -> 201
  const resReqLegit = await fetch(`${BASE_URL}/requests`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${requesterToken}`
    },
    body: JSON.stringify({
      materialId: testMatId,
      requesterEmail: 'fake_email@spoofed.com', // Body email is ignored in favor of token
      reason: 'Course study guide',
      handover: 'Department Lab'
    })
  });
  const reqData = await resReqLegit.json();
  const testReqId = reqData.request?.id;
  const boundRequesterId = reqData.request?.requester?.id;
  assert(
    'Request creation binds strictly to token caller, ignoring spoofed requesterEmail',
    resReqLegit.status === 201 && boundRequesterId === requester.id,
    `HTTP ${resReqLegit.status}, Bound Requester ID: ${boundRequesterId}`
  );

  // D3. Duplicate active request returns 409 Conflict
  const resDupReq = await fetch(`${BASE_URL}/requests`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${requesterToken}`
    },
    body: JSON.stringify({
      materialId: testMatId,
      reason: 'Duplicate attempt',
      handover: 'Department Lab'
    })
  });
  assert('Duplicate active request returns 409 Conflict', resDupReq.status === 409, `HTTP ${resDupReq.status}`);

  // D4. Malformed request ID returns 400
  const resMalformedReq = await fetch(`${BASE_URL}/requests/invalid-req-id/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({ status: 'accepted' })
  });
  assert('Malformed request ID returns 400 Bad Request', resMalformedReq.status === 400, `HTTP ${resMalformedReq.status}`);

  // D5. Attacker tries to accept victim's material request
  const resAttackerAccept = await fetch(`${BASE_URL}/requests/${testReqId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${attackerToken}`
    },
    body: JSON.stringify({ status: 'accepted', userEmail: owner.email })
  });
  assert('Attacker cannot accept request even with victim email in body', resAttackerAccept.status === 403, `HTTP ${resAttackerAccept.status}`);

  // D6. Request accept without token returns 401
  const resAcceptNoToken = await fetch(`${BASE_URL}/requests/${testReqId}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'accepted' })
  });
  assert('Request accept without token returns 401', resAcceptNoToken.status === 401, `HTTP ${resAcceptNoToken.status}`);

  // D7. Legitimate owner accepts request with Bearer token -> 200
  const resOwnerAccept = await fetch(`${BASE_URL}/requests/${testReqId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({ status: 'accepted' })
  });
  assert('Legitimate owner accepts request with verified token returns 200', resOwnerAccept.status === 200, `HTTP ${resOwnerAccept.status}`);

  // D8. Attacker tries to complete request
  const resAttackerComplete = await fetch(`${BASE_URL}/requests/${testReqId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${attackerToken}`
    },
    body: JSON.stringify({ status: 'completed', userEmail: requester.email })
  });
  assert('Attacker cannot complete request even with requester email in body', resAttackerComplete.status === 403, `HTTP ${resAttackerComplete.status}`);

  // D9. Legitimate requester completes request with Bearer token -> 200
  const resRequesterComplete = await fetch(`${BASE_URL}/requests/${testReqId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${requesterToken}`
    },
    body: JSON.stringify({ status: 'completed' })
  });
  assert('Legitimate requester completes request with verified token returns 200', resRequesterComplete.status === 200, `HTTP ${resRequesterComplete.status}`);

  // ==========================================
  // SECTION E: COLLECTION REQUEST AUTHORIZATION
  // ==========================================

  // E1. Collection creation without token returns 401
  const resColNoToken = await fetch(`${BASE_URL}/collections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ materialId: testMatId, recyclerEmail: 'recycler_hub@cauvery.org' })
  });
  assert('Collection request creation without token returns 401', resColNoToken.status === 401, `HTTP ${resColNoToken.status}`);

  // E2. Legitimate owner creates collection request with Bearer token
  const resColLegit = await fetch(`${BASE_URL}/collections`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({
      materialId: testMatId,
      recyclerEmail: 'recycler_hub@cauvery.org',
      recyclerName: 'Cauvery Recycler Hub',
      scheduledDate: '2026-11-01',
      scheduledTime: '10:00 AM'
    })
  });
  const colData = await resColLegit.json();
  const testColId = colData.collection?.id;
  assert('Legitimate owner creates collection request with token returns 201', resColLegit.status === 201 && testColId > 0, `HTTP ${resColLegit.status}, ID: ${testColId}`);

  // Generate recycler token for collection verification
  const recyclerToken = jwt.sign(
    { id: colData.collection?.recycler?.id || 999, email: 'recycler_hub@cauvery.org', role: 'Recycler' },
    JWT_SECRET,
    { expiresIn: '1h' }
  );

  // E3. Malformed collection ID returns 400
  const resMalformedCol = await fetch(`${BASE_URL}/collections/malformed-col-id/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({ status: 'Scheduled' })
  });
  assert('Malformed collection ID returns 400 Bad Request', resMalformedCol.status === 400, `HTTP ${resMalformedCol.status}`);

  // E4. Attacker tries to update collection status
  const resAttackerCol = await fetch(`${BASE_URL}/collections/${testColId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${attackerToken}`
    },
    body: JSON.stringify({ status: 'Completed', userEmail: owner.email })
  });
  assert('Attacker cannot update collection status even with owner email in body', resAttackerCol.status === 403, `HTTP ${resAttackerCol.status}`);

  // E5. Collection status update without token returns 401
  const resColStatusNoToken = await fetch(`${BASE_URL}/collections/${testColId}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'Scheduled' })
  });
  assert('Collection status update without token returns 401', resColStatusNoToken.status === 401, `HTTP ${resColStatusNoToken.status}`);

  // E6. Participating recycler schedules collection with verified token -> 200
  const resRecyclerSchedule = await fetch(`${BASE_URL}/collections/${testColId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${recyclerToken}`
    },
    body: JSON.stringify({ status: 'Scheduled' })
  });
  assert('Participating recycler schedules collection with verified token returns 200', resRecyclerSchedule.status === 200, `HTTP ${resRecyclerSchedule.status}`);

  // E7. Participating owner completes collection with verified token -> 200
  const resOwnerColComplete = await fetch(`${BASE_URL}/collections/${testColId}/status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ownerToken}`
    },
    body: JSON.stringify({ status: 'Completed' })
  });
  assert('Participating owner completes collection with verified token returns 200', resOwnerColComplete.status === 200, `HTTP ${resOwnerColComplete.status}`);

  // ==========================================
  // CLEANUP TEMPORARY TEST DATA
  // ==========================================
  console.log('\n--- Cleaning up temporary test records ---');
  if (testColId) await pool.query('DELETE FROM collection_requests WHERE id = ?', [testColId]);
  if (testReqId) {
    await pool.query('DELETE FROM notifications WHERE related_request_id = ?', [testReqId]);
    await pool.query('DELETE FROM material_requests WHERE id = ?', [testReqId]);
  }
  if (testMatId) await pool.query('DELETE FROM materials WHERE id = ?', [testMatId]);
  await pool.query('DELETE FROM recyclers WHERE email = ?', ['recycler_hub@cauvery.org']);
  if (attackerId) await pool.query('DELETE FROM users WHERE id = ?', [attackerId]);

  console.log('Cleanup finished.\n');
  console.log('====================================================');
  console.log(`TOTAL SECURITY TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('====================================================');

  await pool.end();
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => {
  console.error('Test run failed with error:', err);
  process.exit(1);
});
