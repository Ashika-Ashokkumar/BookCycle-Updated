const express = require('express');
const {
  getRequests,
  createRequest,
  updateRequestStatus
} = require('../controllers/requestController');

const router = express.Router();

router.get('/', getRequests);
router.post('/', createRequest);
router.patch('/:id/status', updateRequestStatus);

module.exports = router;
