-- =============================================================================
-- BookCycle Step 6A: Final Approved Five-Trigger Consistency Implementation
-- Platform: Supabase PostgreSQL (Idempotent Migration Script)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- TRIGGER 1: Exactly-Once Increment of requests_count
-- Table: public.material_requests (AFTER INSERT)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_material_request_created()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_updated_rows INT;
BEGIN
  UPDATE public.materials
  SET requests_count = requests_count + 1
  WHERE id = NEW.material_id;

  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;

  IF v_updated_rows <> 1 THEN
    RAISE EXCEPTION 'Parent material with ID % not found for request count increment', NEW.material_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_material_request_created() OWNER TO postgres;

-- -----------------------------------------------------------------------------
-- TRIGGER 2: Student Material Request State Transitions & Parent Sync
-- Table: public.material_requests (AFTER UPDATE OF status, material_id)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_material_request_status_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_mat_status VARCHAR(20);
  v_other_accepted_count INT;
BEGIN
  -- 2.0 Prevent changing material_id on existing requests
  IF OLD.material_id IS DISTINCT FROM NEW.material_id THEN
    RAISE EXCEPTION 'material_id cannot be changed on an existing material request'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;

  -- 2.1 Enforce terminal states (completed, cancelled, rejected cannot be transitioned)
  IF OLD.status IN ('completed', 'cancelled', 'rejected') THEN
    RAISE EXCEPTION 'Cannot transition from terminal request status "%"', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- 2.2 Enforce valid forward transitions
  IF OLD.status = 'pending' THEN
    IF NEW.status NOT IN ('accepted', 'rejected', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid transition: pending request cannot transition to "%"', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status = 'accepted' THEN
    IF NEW.status = 'pending' THEN
      RAISE EXCEPTION 'Invalid transition: accepted request cannot be reverted to pending'
        USING ERRCODE = 'check_violation';
    ELSIF NEW.status NOT IN ('completed', 'cancelled', 'rejected') THEN
      RAISE EXCEPTION 'Invalid transition: accepted request cannot transition to "%"', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unrecognized initial request status "%"', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- 2.3 Acquire exclusive lock on parent material
  SELECT status INTO v_mat_status
  FROM public.materials
  WHERE id = NEW.material_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent material with ID % not found', NEW.material_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- 2.4 Transition: Request Accepted
  IF NEW.status = 'accepted' THEN
    IF v_mat_status <> 'Available' THEN
      RAISE EXCEPTION 'Cannot accept request: material is currently "%" and cannot be reserved', v_mat_status
        USING ERRCODE = 'check_violation';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.material_requests
      WHERE material_id = NEW.material_id
        AND status = 'accepted'
        AND id <> NEW.id
    ) THEN
      RAISE EXCEPTION 'Cannot accept request: another request for this material is already accepted'
        USING ERRCODE = 'check_violation';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.collection_requests
      WHERE material_id = NEW.material_id
        AND status IN ('Accepted', 'Scheduled')
    ) THEN
      RAISE EXCEPTION 'Cannot accept request: a collection pickup for this material is already confirmed'
        USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.materials
    SET status = 'Reserved'
    WHERE id = NEW.material_id;

  -- 2.5 Transition: Request Completed (Strictly requires material to be Reserved)
  ELSIF NEW.status = 'completed' THEN
    IF v_mat_status <> 'Reserved' THEN
      RAISE EXCEPTION 'Cannot complete request: material is currently "%" (must be "Reserved")', v_mat_status
        USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.materials
    SET status = 'Completed'
    WHERE id = NEW.material_id;

  -- 2.6 Transition: Request Cancelled or Rejected from 'accepted'
  ELSIF OLD.status = 'accepted' AND NEW.status IN ('cancelled', 'rejected') THEN
    IF v_mat_status = 'Reserved' THEN
      SELECT COUNT(*) INTO v_other_accepted_count
      FROM public.material_requests
      WHERE material_id = NEW.material_id
        AND status = 'accepted'
        AND id <> NEW.id;

      IF v_other_accepted_count = 0 AND NOT EXISTS (
        SELECT 1 FROM public.collection_requests
        WHERE material_id = NEW.material_id
          AND status IN ('Accepted', 'Scheduled')
      ) THEN
        UPDATE public.materials
        SET status = 'Available'
        WHERE id = NEW.material_id;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_material_request_status_change() OWNER TO postgres;

-- -----------------------------------------------------------------------------
-- TRIGGER 3A: Collection Request Timestamp Fail-Safe
-- Table: public.collection_requests (BEFORE UPDATE OF status)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_collection_request_completed_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'Completed' AND OLD.status IS DISTINCT FROM 'Completed' THEN
    NEW.completed_at = COALESCE(NEW.completed_at, now());
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_collection_request_completed_at() OWNER TO postgres;

-- -----------------------------------------------------------------------------
-- TRIGGER 3B: Collection Request State Transitions & Parent Sync
-- Table: public.collection_requests (AFTER UPDATE OF status, material_id)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_collection_request_status_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_mat_status VARCHAR(20);
BEGIN
  -- 3.0 Prevent changing material_id on existing requests
  IF OLD.material_id IS DISTINCT FROM NEW.material_id THEN
    RAISE EXCEPTION 'material_id cannot be changed on an existing collection request'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;

  -- 3.1 Enforce terminal states
  IF OLD.status IN ('Completed', 'Rejected', 'Cancelled') THEN
    RAISE EXCEPTION 'Cannot transition from terminal collection status "%"', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- 3.2 Enforce valid forward transitions
  IF OLD.status = 'Pending' THEN
    IF NEW.status NOT IN ('Accepted', 'Rejected', 'Cancelled') THEN
      RAISE EXCEPTION 'Invalid transition: Pending collection request cannot transition to "%"', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status = 'Accepted' THEN
    IF NEW.status = 'Pending' THEN
      RAISE EXCEPTION 'Invalid transition: Accepted collection request cannot be reverted to Pending'
        USING ERRCODE = 'check_violation';
    ELSIF NEW.status NOT IN ('Scheduled', 'Completed', 'Rejected', 'Cancelled') THEN
      RAISE EXCEPTION 'Invalid transition: Accepted collection request cannot transition to "%"', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status = 'Scheduled' THEN
    IF NEW.status IN ('Pending', 'Accepted') THEN
      RAISE EXCEPTION 'Invalid backward transition: Scheduled collection request cannot be reverted to "%"', NEW.status
        USING ERRCODE = 'check_violation';
    ELSIF NEW.status NOT IN ('Completed', 'Rejected', 'Cancelled') THEN
      RAISE EXCEPTION 'Invalid transition: Scheduled collection request cannot transition to "%"', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unrecognized initial collection status "%"', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- 3.3 Acquire exclusive lock on parent material
  SELECT status INTO v_mat_status
  FROM public.materials
  WHERE id = NEW.material_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent material with ID % not found', NEW.material_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- 3.4 Transition: Collection Confirmed (Accepted or Scheduled from Pending)
  IF NEW.status IN ('Accepted', 'Scheduled') AND OLD.status = 'Pending' THEN
    IF EXISTS (
      SELECT 1 FROM public.material_requests
      WHERE material_id = NEW.material_id
        AND status = 'accepted'
    ) THEN
      RAISE EXCEPTION 'Cannot confirm collection: material is already reserved by an accepted student request'
        USING ERRCODE = 'check_violation';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.collection_requests
      WHERE material_id = NEW.material_id
        AND status IN ('Accepted', 'Scheduled')
        AND id <> NEW.id
    ) THEN
      RAISE EXCEPTION 'Cannot confirm collection: another collection is already active for this material'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_mat_status <> 'Available' THEN
      RAISE EXCEPTION 'Cannot confirm collection: material is currently "%" and cannot be reserved', v_mat_status
        USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.materials
    SET status = 'Reserved'
    WHERE id = NEW.material_id;

  -- 3.5 Transition: Collection Completed (Strictly requires material to be Reserved)
  ELSIF NEW.status = 'Completed' THEN
    IF OLD.status NOT IN ('Accepted', 'Scheduled') THEN
      RAISE EXCEPTION 'Cannot complete collection: request must be Accepted or Scheduled (current: "%")', OLD.status
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_mat_status <> 'Reserved' THEN
      RAISE EXCEPTION 'Cannot complete collection: material is currently "%" (must be "Reserved")', v_mat_status
        USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.materials
    SET status = 'Completed'
    WHERE id = NEW.material_id;

  -- 3.6 Transition: Collection Cancelled or Rejected from an Active State
  ELSIF NEW.status IN ('Cancelled', 'Rejected') AND OLD.status IN ('Accepted', 'Scheduled') THEN
    IF v_mat_status = 'Reserved' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.material_requests
        WHERE material_id = NEW.material_id
          AND status = 'accepted'
      ) AND NOT EXISTS (
        SELECT 1 FROM public.collection_requests
        WHERE material_id = NEW.material_id
          AND status IN ('Accepted', 'Scheduled')
          AND id <> NEW.id
      ) THEN
        UPDATE public.materials
        SET status = 'Available'
        WHERE id = NEW.material_id;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_collection_request_status_change() OWNER TO postgres;

-- -----------------------------------------------------------------------------
-- TRIGGER 4: Parent Material Status Guard
-- Table: public.materials (BEFORE UPDATE OF status)
-- Hardened with pg_trigger_depth() < 2 detection
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_material_status_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_has_active_request BOOLEAN;
  v_has_active_collection BOOLEAN;
  v_has_completed_request BOOLEAN;
  v_has_completed_collection BOOLEAN;
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;

  -- 4.1 Enforce terminal states on materials
  IF OLD.status IN ('Completed', 'Cancelled') THEN
    RAISE EXCEPTION 'Cannot transition from terminal material status "%"', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- 4.2 Query active commitments
  SELECT EXISTS (
    SELECT 1 FROM public.material_requests
    WHERE material_id = NEW.id
      AND status = 'accepted'
  ) INTO v_has_active_request;

  SELECT EXISTS (
    SELECT 1 FROM public.collection_requests
    WHERE material_id = NEW.id
      AND status IN ('Accepted', 'Scheduled')
  ) INTO v_has_active_collection;

  -- 4.3 Direct update to 'Available'
  IF NEW.status = 'Available' THEN
    IF v_has_active_request THEN
      RAISE EXCEPTION 'Cannot set material to Available: an active accepted student request exists'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_has_active_collection THEN
      RAISE EXCEPTION 'Cannot set material to Available: an active confirmed collection pickup exists'
        USING ERRCODE = 'check_violation';
    END IF;

  -- 4.4 Direct update to 'Reserved'
  ELSIF NEW.status = 'Reserved' THEN
    IF NOT v_has_active_request AND NOT v_has_active_collection THEN
      RAISE EXCEPTION 'Cannot set material to Reserved without an active accepted request or confirmed collection'
        USING ERRCODE = 'check_violation';
    END IF;

    -- Strengthened guard: mutual exclusivity
    IF v_has_active_request AND v_has_active_collection THEN
      RAISE EXCEPTION 'Inconsistent reservation: material cannot simultaneously have an active student request and an active collection pickup'
        USING ERRCODE = 'check_violation';
    END IF;

  -- 4.5 Update to 'Completed' (Kernel-Level Trigger Depth Guard)
  ELSIF NEW.status = 'Completed' THEN
    -- Direct API/client statements run at depth 1; child triggers run at depth >= 2
    IF pg_trigger_depth() < 2 THEN
      RAISE EXCEPTION 'Cannot set material to Completed directly. Material completion must be triggered by completing an in-flight request or collection.'
        USING ERRCODE = 'check_violation';
    END IF;

    -- Compound verification: ensure corresponding child record is in completed status
    SELECT EXISTS (
      SELECT 1 FROM public.material_requests
      WHERE material_id = NEW.id
        AND status = 'completed'
    ) INTO v_has_completed_request;

    SELECT EXISTS (
      SELECT 1 FROM public.collection_requests
      WHERE material_id = NEW.id
        AND status = 'Completed'
    ) INTO v_has_completed_collection;

    IF NOT v_has_completed_request AND NOT v_has_completed_collection THEN
      RAISE EXCEPTION 'Cannot set material to Completed: no completed student request or collection pickup exists'
        USING ERRCODE = 'check_violation';
    END IF;

  -- 4.6 Direct update to 'De-listed' or 'Cancelled'
  ELSIF NEW.status IN ('De-listed', 'Cancelled') THEN
    IF v_has_active_request THEN
      RAISE EXCEPTION 'Cannot set material to %: an active accepted student request exists. Cancel or resolve the request first.', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_has_active_collection THEN
      RAISE EXCEPTION 'Cannot set material to %: an active confirmed collection pickup exists. Cancel the collection first.', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_material_status_change() OWNER TO postgres;

-- -----------------------------------------------------------------------------
-- BINDINGS & EXECUTION HARDENING
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_material_request_created ON public.material_requests;
CREATE TRIGGER trg_material_request_created
  AFTER INSERT ON public.material_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_material_request_created();

DROP TRIGGER IF EXISTS trg_material_request_status_change ON public.material_requests;
CREATE TRIGGER trg_material_request_status_change
  AFTER UPDATE OF status, material_id ON public.material_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_material_request_status_change();

DROP TRIGGER IF EXISTS trg_collection_requests_completed_at ON public.collection_requests;
CREATE TRIGGER trg_collection_requests_completed_at
  BEFORE UPDATE OF status ON public.collection_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_collection_request_completed_at();

DROP TRIGGER IF EXISTS trg_collection_request_status_change ON public.collection_requests;
CREATE TRIGGER trg_collection_request_status_change
  AFTER UPDATE OF status, material_id ON public.collection_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_collection_request_status_change();

DROP TRIGGER IF EXISTS trg_material_status_change ON public.materials;
CREATE TRIGGER trg_material_status_change
  BEFORE UPDATE OF status ON public.materials
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_material_status_change();

-- Revoke direct execution privileges from public, anon, and authenticated roles
REVOKE ALL ON FUNCTION public.handle_material_request_created() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_material_request_status_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_collection_request_completed_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_collection_request_status_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_material_status_change() FROM PUBLIC, anon, authenticated;
