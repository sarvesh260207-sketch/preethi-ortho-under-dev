ALTER TABLE public.clinic_booking_settings
  DROP CONSTRAINT IF EXISTS clinic_booking_hours_window_valid;
ALTER TABLE public.clinic_service_booking_settings
  DROP CONSTRAINT IF EXISTS clinic_service_hours_window_valid;

ALTER TABLE public.clinic_booking_settings
  ADD CONSTRAINT clinic_booking_hours_window_valid
  CHECK (opens_at IS NOT NULL AND closes_at IS NOT NULL AND opens_at < closes_at
    AND xray_opens_at IS NOT NULL AND xray_opens_at >= opens_at AND xray_opens_at < closes_at);

ALTER TABLE public.clinic_service_booking_settings
  ADD CONSTRAINT clinic_service_hours_window_valid
  CHECK (opens_at IS NOT NULL AND closes_at IS NOT NULL AND opens_at < closes_at);

CREATE OR REPLACE FUNCTION public.guard_clinic_service_booking_window()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $function$
DECLARE v_base public.clinic_booking_settings%ROWTYPE;
BEGIN
  SELECT * INTO v_base FROM public.clinic_booking_settings WHERE id = 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Clinic booking timings are not configured.'; END IF;
  IF NEW.opens_at IS NULL OR NEW.closes_at IS NULL OR NEW.closes_at <= NEW.opens_at THEN
    RAISE EXCEPTION 'Closing time must be later than opening time.' USING ERRCODE = '22007';
  END IF;
  IF NEW.opens_at < v_base.opens_at OR NEW.closes_at > v_base.closes_at THEN
    RAISE EXCEPTION 'Service timings must remain within the clinic-wide operating hours (% to %).', v_base.opens_at, v_base.closes_at USING ERRCODE = '22007';
  END IF;
  IF NEW.service ~* 'x-?ray' AND NEW.opens_at < v_base.xray_opens_at THEN
    RAISE EXCEPTION 'Digital X-ray cannot open before the configured X-ray opening time (%).', v_base.xray_opens_at USING ERRCODE = '22007';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_clinic_service_booking_window ON public.clinic_service_booking_settings;
CREATE TRIGGER guard_clinic_service_booking_window
BEFORE INSERT OR UPDATE OF service, opens_at, closes_at ON public.clinic_service_booking_settings
FOR EACH ROW EXECUTE FUNCTION public.guard_clinic_service_booking_window();

CREATE OR REPLACE FUNCTION public.guard_clinic_booking_settings_window()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $function$
DECLARE v_conflicts text;
BEGIN
  IF NEW.opens_at IS NULL OR NEW.closes_at IS NULL OR NEW.xray_opens_at IS NULL
     OR NEW.closes_at <= NEW.opens_at OR NEW.xray_opens_at < NEW.opens_at
     OR NEW.xray_opens_at >= NEW.closes_at THEN
    RAISE EXCEPTION 'Clinic closing time must be later than opening time, and X-ray opening must fall inside clinic hours.' USING ERRCODE = '22007';
  END IF;
  SELECT string_agg(service || ' (' || to_char(opens_at, 'HH12:MI AM') || '–' ||
    to_char(closes_at, 'HH12:MI AM') || ')', ', ' ORDER BY service)
  INTO v_conflicts FROM public.clinic_service_booking_settings
  WHERE opens_at < NEW.opens_at OR closes_at > NEW.closes_at
     OR (service ~* 'x-?ray' AND opens_at < NEW.xray_opens_at);
  IF v_conflicts IS NOT NULL THEN
    RAISE EXCEPTION 'Clinic hours cannot be changed because these service schedules would fall outside the new hours: %.', v_conflicts USING ERRCODE = '22007';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_clinic_booking_settings_window ON public.clinic_booking_settings;
CREATE TRIGGER guard_clinic_booking_settings_window
BEFORE UPDATE OF opens_at, closes_at, xray_opens_at ON public.clinic_booking_settings
FOR EACH ROW EXECUTE FUNCTION public.guard_clinic_booking_settings_window();

CREATE OR REPLACE FUNCTION public.save_clinic_booking_timing(
  p_scope text, p_opens_at time without time zone, p_closes_at time without time zone,
  p_expected_base_updated_at timestamp with time zone,
  p_expected_service_updated_at timestamp with time zone DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  v_base public.clinic_booking_settings%ROWTYPE;
  v_service_updated_at timestamptz;
  v_service_exists boolean;
BEGIN
  IF auth.uid() IS NULL OR lower(coalesce(auth.jwt() ->> 'email', '')) <> 'preethiod2026@gmail.com' THEN
    RAISE EXCEPTION 'Only the authorised clinic admin can update booking timings.' USING ERRCODE = '42501';
  END IF;
  IF p_opens_at IS NULL OR p_closes_at IS NULL OR p_closes_at <= p_opens_at THEN
    RAISE EXCEPTION 'Closing time must be later than opening time.' USING ERRCODE = '22007';
  END IF;
  SELECT * INTO v_base FROM public.clinic_booking_settings WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The main clinic booking settings row is missing.'; END IF;
  IF p_expected_base_updated_at IS NULL OR v_base.updated_at IS DISTINCT FROM p_expected_base_updated_at THEN
    RAISE EXCEPTION 'Clinic timings changed since you opened this editor. Fetch the latest timings and try again.' USING ERRCODE = '40001';
  END IF;
  IF p_scope = 'all' THEN
    UPDATE public.clinic_booking_settings
    SET opens_at = p_opens_at, closes_at = p_closes_at, xray_opens_at = p_opens_at,
        updated_at = clock_timestamp()
    WHERE id = 1 RETURNING * INTO v_base;
    RETURN jsonb_build_object('scope','all','opens_at',v_base.opens_at,
      'closes_at',v_base.closes_at,'xray_opens_at',v_base.xray_opens_at,'updated_at',v_base.updated_at);
  END IF;
  IF p_scope IS NULL OR p_scope NOT IN
    ('Orthopaedics','General Check-ups','Diabetes care','Digital X-ray','Pharmacy services') THEN
    RAISE EXCEPTION 'The selected service is not configured for an individual booking schedule.' USING ERRCODE = '22023';
  END IF;
  IF p_opens_at < v_base.opens_at OR p_closes_at > v_base.closes_at THEN
    RAISE EXCEPTION 'Service timings must remain within clinic-wide hours (% to %).', v_base.opens_at, v_base.closes_at USING ERRCODE = '22007';
  END IF;
  IF p_scope = 'Digital X-ray' AND p_opens_at < v_base.xray_opens_at THEN
    RAISE EXCEPTION 'Digital X-ray cannot open before the configured X-ray opening time (%).', v_base.xray_opens_at USING ERRCODE = '22007';
  END IF;
  SELECT updated_at INTO v_service_updated_at FROM public.clinic_service_booking_settings
  WHERE service = p_scope FOR UPDATE;
  v_service_exists := FOUND;
  IF v_service_exists THEN
    IF p_expected_service_updated_at IS NULL OR v_service_updated_at IS DISTINCT FROM p_expected_service_updated_at THEN
      RAISE EXCEPTION 'The selected service timings changed in another session. Fetch the latest values before saving.' USING ERRCODE = '40001';
    END IF;
  ELSIF p_expected_service_updated_at IS NOT NULL THEN
    RAISE EXCEPTION 'The selected service timing record no longer exists. Fetch the latest values before saving.' USING ERRCODE = '40001';
  END IF;
  INSERT INTO public.clinic_service_booking_settings(service,opens_at,closes_at,updated_at)
  VALUES(p_scope,p_opens_at,p_closes_at,clock_timestamp())
  ON CONFLICT(service) DO UPDATE SET opens_at=EXCLUDED.opens_at,
    closes_at=EXCLUDED.closes_at,updated_at=EXCLUDED.updated_at
  RETURNING updated_at INTO v_service_updated_at;
  RETURN jsonb_build_object('scope',p_scope,'opens_at',p_opens_at,
    'closes_at',p_closes_at,'updated_at',v_service_updated_at);
END;
$function$;

REVOKE ALL ON FUNCTION public.save_clinic_booking_timing(text,time without time zone,time without time zone,timestamp with time zone,timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_clinic_booking_timing(text,time without time zone,time without time zone,timestamp with time zone,timestamp with time zone) TO authenticated;
