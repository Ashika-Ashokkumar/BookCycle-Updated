-- BookCycle Database Schema
-- Database: bookcycle

CREATE DATABASE IF NOT EXISTS `bookcycle`
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE `bookcycle`;

-- -------------------------------------------------------------
-- 1. Table: users
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `users` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `full_name` VARCHAR(150) NOT NULL,
  `email` VARCHAR(191) NOT NULL UNIQUE,
  `password_hash` VARCHAR(255) NOT NULL,
  `role` VARCHAR(50) NOT NULL DEFAULT 'Student',
  `phone` VARCHAR(20) NULL,
  `city` VARCHAR(100) NOT NULL,
  `area` VARCHAR(100) NOT NULL,
  `status` ENUM('Active', 'Blocked', 'Suspended') DEFAULT 'Active',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_users_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -------------------------------------------------------------
-- 2. Table: recyclers
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `recyclers` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `business_name` VARCHAR(200) NOT NULL,
  `contact_person` VARCHAR(150) NOT NULL,
  `phone` VARCHAR(20) NOT NULL,
  `email` VARCHAR(191) NOT NULL UNIQUE,
  `business_type` VARCHAR(100) NOT NULL,
  `city` VARCHAR(100) NOT NULL,
  `area` VARCHAR(100) NOT NULL,
  `address` TEXT NOT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `status` ENUM('Pending Verification', 'Approved', 'Rejected') DEFAULT 'Pending Verification',
  `rejection_reason` TEXT NULL,
  `registered_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_recyclers_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -------------------------------------------------------------
-- 3. Table: admins
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `admins` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `email` VARCHAR(191) NOT NULL UNIQUE,
  `password_hash` VARCHAR(255) NOT NULL,
  `full_name` VARCHAR(150) NOT NULL,
  `role` VARCHAR(50) NOT NULL DEFAULT 'Curator Admin',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -------------------------------------------------------------
-- 4. Table: materials
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `materials` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `user_id` INT NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `purpose` ENUM('Donate', 'Reuse', 'Recycle') NOT NULL,
  `category` VARCHAR(100) NOT NULL,
  `material_condition` VARCHAR(50) NOT NULL,
  `quantity` VARCHAR(50) NOT NULL,
  `subject` VARCHAR(100) NOT NULL,
  `city` VARCHAR(100) NOT NULL,
  `area` VARCHAR(100) NOT NULL,
  `description` TEXT NULL,
  `instructions` TEXT NULL,
  `status` ENUM('Available', 'Reserved', 'Completed', 'De-listed', 'Cancelled') DEFAULT 'Available',
  `requests_count` INT DEFAULT 0,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `fk_materials_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  INDEX `idx_materials_user_id` (`user_id`),
  INDEX `idx_materials_purpose` (`purpose`),
  INDEX `idx_materials_status` (`status`),
  INDEX `idx_materials_city` (`city`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -------------------------------------------------------------
-- 5. Table: material_requests
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `material_requests` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `material_id` INT NOT NULL,
  `requester_id` INT NOT NULL,
  `owner_id` INT NOT NULL,
  `reason` TEXT NOT NULL,
  `handover_method` VARCHAR(100) NULL,
  `status` ENUM('pending', 'accepted', 'rejected', 'completed', 'cancelled') DEFAULT 'pending',
  -- Pickup handover fields
  `meetup_location` VARCHAR(255) NULL,
  `pickup_date` DATE NULL,
  `pickup_time` VARCHAR(50) NULL,
  `pickup_confirmed` TINYINT(1) NOT NULL DEFAULT 0,
  `otp_hash` VARCHAR(255) NULL,
  `otp_encrypted` TEXT NULL,
  `otp_expires_at` DATETIME NULL,
  `otp_attempts` INT NOT NULL DEFAULT 0,
  -- Courier handover fields
  `recipient_name` VARCHAR(255) NULL,
  `contact_number` VARCHAR(50) NULL,
  `delivery_address` TEXT NULL,
  `delivery_city` VARCHAR(100) NULL,
  `delivery_state` VARCHAR(100) NULL,
  `delivery_pincode` VARCHAR(20) NULL,
  `courier_name` VARCHAR(100) NULL,
  `tracking_number` VARCHAR(100) NULL,
  `dispatched_at` DATETIME NULL,
  `owner_confirmed_at` DATETIME NULL,
  `requester_confirmed_at` DATETIME NULL,
  `completed_at` DATETIME NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `fk_material_requests_material` FOREIGN KEY (`material_id`) REFERENCES `materials` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_material_requests_requester` FOREIGN KEY (`requester_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_material_requests_owner` FOREIGN KEY (`owner_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  INDEX `idx_material_requests_material_id` (`material_id`),
  INDEX `idx_material_requests_requester_id` (`requester_id`),
  INDEX `idx_material_requests_owner_id` (`owner_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -------------------------------------------------------------
-- 6. Table: collection_requests
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `collection_requests` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `material_id` INT NOT NULL,
  `recycler_id` INT NOT NULL,
  `owner_id` INT NOT NULL,
  `scheduled_date` DATE NULL,
  `scheduled_time` VARCHAR(50) NULL,
  `scheduled_at` DATETIME NULL,
  `completed_at` DATETIME NULL,
  `status` ENUM('Pending', 'Accepted', 'Scheduled', 'Completed', 'Rejected', 'Cancelled') DEFAULT 'Pending',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `fk_collection_requests_material` FOREIGN KEY (`material_id`) REFERENCES `materials` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_collection_requests_recycler` FOREIGN KEY (`recycler_id`) REFERENCES `recyclers` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_collection_requests_owner` FOREIGN KEY (`owner_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  INDEX `idx_collection_requests_material_id` (`material_id`),
  INDEX `idx_collection_requests_recycler_id` (`recycler_id`),
  INDEX `idx_collection_requests_owner_id` (`owner_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -------------------------------------------------------------
-- 7. Table: notifications
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `notifications` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `user_id` INT NOT NULL,
  `type` VARCHAR(50) NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `message` TEXT NOT NULL,
  `related_request_id` INT NULL,
  `is_read` BOOLEAN DEFAULT FALSE,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `fk_notifications_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  INDEX `idx_notifications_user_id` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -------------------------------------------------------------
-- 8. Table: reports_complaints
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `reports_complaints` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `incident_code` VARCHAR(50) NOT NULL UNIQUE,
  `type` ENUM('Material Listing', 'User Account', 'Complaint') NOT NULL,
  `subject` VARCHAR(255) NOT NULL,
  `description` TEXT NOT NULL,
  `category` VARCHAR(100) NOT NULL,
  `priority` ENUM('Normal', 'High', 'Urgent') DEFAULT 'Normal',
  `status` ENUM('Open', 'Under Review', 'Resolved', 'Dismissed') DEFAULT 'Open',
  `reporter_id` INT NULL,
  `reported_material_id` INT NULL,
  `reported_user_id` INT NULL,
  `resolution_note` TEXT NULL,
  `resolved_at` DATETIME NULL,
  `reviewed_at` DATETIME NULL,
  `dismissed_at` DATETIME NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `fk_reports_complaints_reporter` FOREIGN KEY (`reporter_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_reports_complaints_material` FOREIGN KEY (`reported_material_id`) REFERENCES `materials` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_reports_complaints_user` FOREIGN KEY (`reported_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  INDEX `idx_reports_complaints_reporter_id` (`reporter_id`),
  INDEX `idx_reports_complaints_material_id` (`reported_material_id`),
  INDEX `idx_reports_complaints_user_id` (`reported_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
