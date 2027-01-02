CREATE OR REPLACE FUNCTION public.save_clinic_booking_timing(
  p_scope text,
  p_opens_at time without time zone,
  p_closes_at time without time zone,
  p_expected_base_updated_at timestamp with time zone,
  p_expected_service_updated_at timestamp with time zone DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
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

  SELECT updated_at INTO v_base_updated_at
  FROM public.clinic_booking_settings WHERE id = 1 FOR UPDATE;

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
    SET opens_at = p_opens_at, closes_at = p_closes_at,
        xray_opens_at = p_opens_at, updated_at = clock_timestamp()
    WHERE id = 1
    RETURNING updated_at INTO v_base_updated_at;

    DELETE FROM public.clinic_service_booking_settings;

    RETURN jsonb_build_object('scope','all','opens_at',p_opens_at,
      'closes_at',p_closes_at,'updated_at',v_base_updated_at);
  END IF;

  IF p_scope IS NULL OR p_scope NOT IN
    ('Orthopaedics','General Check-ups','Diabetes care','Pharmacy services') THEN
    RAISE EXCEPTION 'The selected service is not supported for an individual booking schedule.'
      USING ERRCODE = '22023';
  END IF;

  SELECT updated_at INTO v_service_updated_at
  FROM public.clinic_service_booking_settings
  WHERE service = p_scope FOR UPDATE;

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

  INSERT INTO public.clinic_service_booking_settings(service,opens_at,closes_at,updated_at)
  VALUES(p_scope,p_opens_at,p_closes_at,clock_timestamp())
  ON CONFLICT(service) DO UPDATE
  SET opens_at=EXCLUDED.opens_at,closes_at=EXCLUDED.closes_at,updated_at=EXCLUDED.updated_at
  RETURNING updated_at INTO v_service_updated_at;

  RETURN jsonb_build_object('scope',p_scope,'opens_at',p_opens_at,
    'closes_at',p_closes_at,'updated_at',v_service_updated_at);
END;
$function$;

REVOKE ALL ON FUNCTION public.save_clinic_booking_timing(text,time without time zone,time without time zone,timestamp with time zone,timestamp with time zone)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_clinic_booking_timing(text,time without time zone,time without time zone,timestamp with time zone,timestamp with time zone)
  TO authenticated;

GRANT UPDATE ON public.clinic_booking_settings TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.clinic_service_booking_settings TO authenticated;

DROP POLICY IF EXISTS "Clinic owner can update booking hours" ON public.clinic_booking_settings;
CREATE POLICY "Clinic owner can update booking hours"
ON public.clinic_booking_settings FOR UPDATE TO authenticated
USING (lower(coalesce((select auth.jwt() ->> 'email'),''))='preethiod2026@gmail.com')
WITH CHECK (lower(coalesce((select auth.jwt() ->> 'email'),''))='preethiod2026@gmail.com');

DROP POLICY IF EXISTS "Clinic owner can insert service booking settings" ON public.clinic_service_booking_settings;
CREATE POLICY "Clinic owner can insert service booking settings"
ON public.clinic_service_booking_settings FOR INSERT TO authenticated
WITH CHECK (lower(coalesce((select auth.jwt() ->> 'email'),''))='preethiod2026@gmail.com');

DROP POLICY IF EXISTS "Clinic owner can update service booking settings" ON public.clinic_service_booking_settings;
CREATE POLICY "Clinic owner can update service booking settings"
ON public.clinic_service_booking_settings FOR UPDATE TO authenticated
USING (lower(coalesce((select auth.jwt() ->> 'email'),''))='preethiod2026@gmail.com')
WITH CHECK (lower(coalesce((select auth.jwt() ->> 'email'),''))='preethiod2026@gmail.com');

DROP POLICY IF EXISTS "Clinic owner can delete service booking settings" ON public.clinic_service_booking_settings;
CREATE POLICY "Clinic owner can delete service booking settings"
ON public.clinic_service_booking_settings FOR DELETE TO authenticated
USING (lower(coalesce((select auth.jwt() ->> 'email'),''))='preethiod2026@gmail.com');

REVOKE ALL ON FUNCTION public.enforce_sunday_appointment_window() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.normalize_public_appointment() FROM PUBLIC, anon, authenticated;
