UPDATE public.clinic_booking_settings
SET opens_at = time '17:00',
    closes_at = time '22:00',
    xray_opens_at = time '17:00',
    updated_at = clock_timestamp()
WHERE id = 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.clinic_booking_settings'::regclass
      AND conname = 'clinic_booking_hours_window_valid'
  ) THEN
    ALTER TABLE public.clinic_booking_settings
      ADD CONSTRAINT clinic_booking_hours_window_valid
      CHECK (
        opens_at >= time '17:00'
        AND closes_at <= time '22:00'
        AND opens_at < closes_at
        AND xray_opens_at >= time '17:00'
        AND xray_opens_at < closes_at
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.clinic_service_booking_settings'::regclass
      AND conname = 'clinic_service_hours_window_valid'
  ) THEN
    ALTER TABLE public.clinic_service_booking_settings
      ADD CONSTRAINT clinic_service_hours_window_valid
      CHECK (
        opens_at >= time '17:00'
        AND closes_at <= time '22:00'
        AND opens_at < closes_at
      );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.save_clinic_booking_timing(
  p_scope text,
  p_opens_at time without time zone,
  p_closes_at time without time zone,
  p_expected_base_updated_at timestamp with time zone,
  p_expected_service_updated_at timestamp with time zone DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_base_updated_at timestamptz;
  v_service_updated_at timestamptz;
  v_service_exists boolean;
BEGIN
  IF auth.uid() IS NULL
     OR lower(coalesce(auth.jwt() ->> 'email', '')) <> 'preethiod2026@gmail.com' THEN
    RAISE EXCEPTION 'Only the authorised clinic admin can update booking timings.'
      USING ERRCODE = '42501';
  END IF;

  IF p_opens_at IS NULL OR p_closes_at IS NULL
     OR p_opens_at < time '17:00'
     OR p_closes_at > time '22:00'
     OR p_closes_at <= p_opens_at THEN
    RAISE EXCEPTION 'Booking timings must be within 5:00 PM–10:00 PM, with closing later than opening.'
      USING ERRCODE = '22007';
  END IF;

  SELECT updated_at
    INTO v_base_updated_at
    FROM public.clinic_booking_settings
   WHERE id = 1
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The main clinic booking settings row is missing.';
  END IF;

  IF p_expected_base_updated_at IS NULL
     OR v_base_updated_at IS DISTINCT FROM p_expected_base_updated_at THEN
    RAISE EXCEPTION 'Clinic timings changed since you opened this editor. Fetch the latest timings and try again.'
      USING ERRCODE = '40001';
  END IF;

  IF p_scope = 'all' THEN
    UPDATE public.clinic_booking_settings
       SET opens_at = p_opens_at,
           closes_at = p_closes_at,
           xray_opens_at = p_opens_at,
           updated_at = clock_timestamp()
     WHERE id = 1
     RETURNING updated_at INTO v_base_updated_at;

    DELETE FROM public.clinic_service_booking_settings;

    RETURN jsonb_build_object(
      'scope', 'all',
      'opens_at', p_opens_at,
      'closes_at', p_closes_at,
      'updated_at', v_base_updated_at
    );
  END IF;

  IF p_scope NOT IN ('Orthopaedics', 'General Check-ups', 'Diabetes care', 'Pharmacy services') THEN
    RAISE EXCEPTION 'The selected service is not supported for an individual booking schedule.'
      USING ERRCODE = '22023';
  END IF;

  SELECT updated_at
    INTO v_service_updated_at
    FROM public.clinic_service_booking_settings
   WHERE service = p_scope
   FOR UPDATE;

  v_service_exists := FOUND;

  IF v_service_exists THEN
    IF p_expected_service_updated_at IS NULL
       OR v_service_updated_at IS DISTINCT FROM p_expected_service_updated_at THEN
      RAISE EXCEPTION 'The selected service timings changed in another session. Fetch the latest values before saving.'
        USING ERRCODE = '40001';
    END IF;
  ELSIF p_expected_service_updated_at IS NOT NULL THEN
    RAISE EXCEPTION 'The selected service timing record no longer exists. Fetch the latest values before saving.'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.clinic_service_booking_settings (service, opens_at, closes_at, updated_at)
  VALUES (p_scope, p_opens_at, p_closes_at, clock_timestamp())
  ON CONFLICT (service) DO UPDATE
    SET opens_at = EXCLUDED.opens_at,
        closes_at = EXCLUDED.closes_at,
        updated_at = EXCLUDED.updated_at
  RETURNING updated_at INTO v_service_updated_at;

  RETURN jsonb_build_object(
    'scope', p_scope,
    'opens_at', p_opens_at,
    'closes_at', p_closes_at,
    'updated_at', v_service_updated_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.save_clinic_booking_timing(text, time without time zone, time without time zone, timestamp with time zone, timestamp with time zone)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_clinic_booking_timing(text, time without time zone, time without time zone, timestamp with time zone, timestamp with time zone)
  TO authenticated;

DROP POLICY IF EXISTS "Clinic owner can update booking hours" ON public.clinic_booking_settings;
DROP POLICY IF EXISTS "Clinic owner can manage service booking settings" ON public.clinic_service_booking_settings;

REVOKE UPDATE ON public.clinic_booking_settings FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.clinic_service_booking_settings FROM anon, authenticated;

REVOKE ALL ON FUNCTION public.record_appointment_notification(uuid, text, text)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.enforce_sunday_appointment_window()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = 'pg_catalog', 'public'
AS $function$
DECLARE
  v_base public.clinic_booking_settings%ROWTYPE;
  v_override public.clinic_service_booking_settings%ROWTYPE;
  v_open time;
  v_close time;
  v_slot_minutes integer;
  v_time time;
  v_open_minutes integer;
  v_time_minutes integer;
BEGIN
  IF NEW.appointment_date IS NULL
     OR extract(isodow FROM NEW.appointment_date) <> 7 THEN
    RAISE EXCEPTION 'Online appointments are available on Sundays only. Other days are for walk-ins.'
      USING ERRCODE = '22007';
  END IF;

  SELECT * INTO v_base
    FROM public.clinic_booking_settings
   WHERE id = 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Clinic booking timings are not configured.';
  END IF;

  SELECT * INTO v_override
    FROM public.clinic_service_booking_settings
   WHERE service = NEW.service;

  IF FOUND THEN
    v_open := v_override.opens_at;
    v_close := v_override.closes_at;
  ELSE
    v_open := CASE
      WHEN coalesce(NEW.service, '') ~* 'x-?ray' THEN v_base.xray_opens_at
      ELSE v_base.opens_at
    END;
    v_close := v_base.closes_at;
  END IF;

  IF trim(coalesce(NEW.appointment_time, '')) ~* '^[0-9]{1,2}:[0-9]{2}[[:space:]]*(AM|PM)$' THEN
    v_time := to_timestamp(upper(trim(NEW.appointment_time)), 'HH12:MI AM')::time;
  ELSE
    BEGIN
      v_time := trim(NEW.appointment_time)::time;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Please choose a valid appointment time.'
        USING ERRCODE = '22007';
    END;
  END IF;

  v_slot_minutes := coalesce(v_base.slot_minutes, 30);
  v_open_minutes := extract(hour FROM v_open)::integer * 60 + extract(minute FROM v_open)::integer;
  v_time_minutes := extract(hour FROM v_time)::integer * 60 + extract(minute FROM v_time)::integer;

  IF v_time < v_open
     OR v_time + make_interval(mins => v_slot_minutes) > v_close THEN
    RAISE EXCEPTION 'The selected appointment time is outside the service booking window.'
      USING ERRCODE = '22007';
  END IF;

  IF extract(second FROM v_time) <> 0
     OR mod(v_time_minutes - v_open_minutes, v_slot_minutes) <> 0 THEN
    RAISE EXCEPTION 'Please choose an available appointment slot.'
      USING ERRCODE = '22007';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS enforce_sunday_appointment_window ON public.appointments;
CREATE TRIGGER enforce_sunday_appointment_window
BEFORE INSERT OR UPDATE OF service, appointment_date, appointment_time
ON public.appointments
FOR EACH ROW
EXECUTE FUNCTION public.enforce_sunday_appointment_window();
