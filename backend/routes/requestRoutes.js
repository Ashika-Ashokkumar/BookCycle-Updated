const express = require('express');
const {
  getRequests,
  createRequest,
  updateRequestStatus,
  confirmOrUpdatePickup,
  verifyOtp,
  updateCourier,
  confirmReceipt
} = require('../controllers/requestController');

const router = express.Router();

router.get('/', getRequests);
router.post('/', createRequest);
router.patch('/:id/status', updateRequestStatus);
router.patch('/:id/pickup', confirmOrUpdatePickup);
router.post('/:id/verify-otp', verifyOtp);
router.patch('/:id/courier', updateCourier);
router.post('/:id/confirm-receipt', confirmReceipt);

module.exports = router;
