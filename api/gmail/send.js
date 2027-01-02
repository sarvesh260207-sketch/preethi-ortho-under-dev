const {
  ADMIN_EMAIL, CLINIC_NAME, CLINIC_ADDRESS, requiredEnv, allowedOrigin, json,
  supabaseRpc, refreshAccessToken, sendGmailMessage, safeText, validEmail
} = require('../_lib/gmail');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function getBookingSettings(service) {
  const key = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
  const url = 'https://vrlwpzbnnmkrfzvkfswc.supabase.co/rest/v1/clinic_booking_settings?id=eq.1&select=opens_at,closes_at,xray_opens_at,slot_minutes&limit=1';
  const response = await fetch(url, { headers: { apikey: key, Accept: 'application/json' } });
  if (!response.ok) throw new Error('Clinic booking hours could not be loaded.');
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error('Clinic booking hours are not configured.');
  const overrideUrl = 'https://vrlwpzbnnmkrfzvkfswc.supabase.co/rest/v1/clinic_service_booking_settings?service=eq.' + encodeURIComponent(service) + '&select=opens_at,closes_at&limit=1';
  const overrideResponse = await fetch(overrideUrl, { headers: { apikey: key, Accept: 'application/json' } });
  if (!overrideResponse.ok) throw new Error('Service booking hours could not be loaded.');
  const overrides = await overrideResponse.json();
  return Array.isArray(overrides) && overrides.length ? { ...rows[0], ...overrides[0], service_override: true } : { ...rows[0], service_override: false };
}
function toMinutes(value) {
  const match = /^(?:[01]\d|2[0-3]):[0-5]\d/.exec(String(value || '').slice(0, 5));
  return match ? Number(match[0].slice(0, 2)) * 60 + Number(match[0].slice(3, 5)) : -1;
}
async function getAppointment(id) {
  const key = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
  const url = 'https://vrlwpzbnnmkrfzvkfswc.supabase.co/rest/v1/appointments?id=eq.' +
    encodeURIComponent(id) + '&select=id,patient_name,email,phone,service,appointment_date,appointment_time,symptoms&limit=1';
  const response = await fetch(url, { headers: { apikey: key, Accept: 'application/json' } });
  if (!response.ok) throw new Error('The saved appointment could not be verified.');
  const rows = await response.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}
async function deliver(accessToken, appointmentId, type, to, subject, body, replyTo) {
  const claim = await supabaseRpc('gmail_claim_delivery', { p_appointment_id: appointmentId, p_recipient_type: type });
  if (claim === 'sent') return true;
  if (claim !== 'claimed') {
    const busyError = new Error('This email is already being processed or its delivery outcome is uncertain. Check before retrying.');
    busyError.deliveryUnknown = true;
    throw busyError;
  }

  try {
    await sendGmailMessage(accessToken, to, subject, body, replyTo);
  } catch (error) {
    try {
      await supabaseRpc('gmail_finish_delivery', {
        p_appointment_id: appointmentId, p_recipient_type: type,
        p_outcome: error.deliveryUnknown ? 'unknown' : 'failed', p_error: error.message
      });
    } catch (_) { console.error('Could not record Gmail delivery failure:', type); }
    throw error;
  }

  try {
    await supabaseRpc('gmail_finish_delivery', {
      p_appointment_id: appointmentId, p_recipient_type: type, p_outcome: 'sent', p_error: null
    });
  } catch (error) {
    const uncertain = new Error('Gmail accepted the email, but the delivery record could not be updated. Check before retrying.');
    uncertain.deliveryUnknown = true;
    try {
      await supabaseRpc('gmail_finish_delivery', {
        p_appointment_id: appointmentId, p_recipient_type: type, p_outcome: 'unknown', p_error: uncertain.message
      });
    } catch (_) { console.error('Could not record uncertain Gmail delivery:', type); }
    throw uncertain;
  }
  return true;
}
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { status: 'error', message: 'Method not allowed.' }); }
  if (!allowedOrigin(req.headers.origin)) return json(res, 403, { status: 'error', message: 'Request origin not allowed.' });
  const appointmentId = req.body && typeof req.body.appointmentId === 'string' ? req.body.appointmentId.trim() : '';
  if (!UUID.test(appointmentId)) return json(res, 400, { status: 'error', message: 'Invalid appointment reference.' });
  try {
    const appointment = await getAppointment(appointmentId);
    if (!appointment) return json(res, 404, { status: 'error', message: 'The appointment record was not found.' });
    const service = safeText(appointment.service || 'General Consultation', 120);
    const settings = await getBookingSettings(service);
    const patientName = safeText(appointment.patient_name, 100);
    const patientEmail = safeText(appointment.email, 254).toLowerCase();
    const phone = safeText(appointment.phone, 18);
    const date = safeText(appointment.appointment_date, 10);
    const time = safeText(appointment.appointment_time, 5);
    const notes = safeText(appointment.symptoms, 1000);
    const xray = /x-?ray/i.test(service);
    const parsedDate = new Date(date + 'T00:00:00Z');
    const timeMatch = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
    const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === date;
    const phoneValid = /^(?:\+?91[ -]?)?[6-9]\d{9}$/.test(phone);
    const minutes = timeMatch ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : -1;
    const opening = toMinutes(settings.opens_at);
    const xrayOpening = toMinutes(settings.xray_opens_at);
    const closing = toMinutes(settings.closes_at);
    const slotMinutes = Number(settings.slot_minutes) || 30;
    const earliest = xray ? (settings.service_override ? opening : Math.max(opening, xrayOpening)) : opening;
    if (patientName.length < 2 || !validEmail(patientEmail) || !phoneValid || !dateValid || !timeMatch ||
        opening < 0 || closing <= opening || earliest < 0 || minutes < earliest || minutes + slotMinutes > closing || (minutes - earliest) % slotMinutes !== 0) {
      return json(res, 422, { status: 'error', message: 'The saved appointment details do not match the clinic booking rules.' });
    }
    const accessToken = await refreshAccessToken();
    const clinicSubject = (xray ? 'Digital X-ray Appointment Request — ' : 'New Appointment Request — ') + patientName + ' (' + service + ')';
    const clinicBody =
      (xray ? 'A new DIGITAL X-RAY appointment request' : 'A new appointment') +
      ' has been saved through the clinic website.\n\nPATIENT DETAILS\nName: ' + patientName +
      '\nEmail: ' + patientEmail + '\nPhone: ' + phone +
      '\n\nAPPOINTMENT DETAILS\nService: ' + service + '\nDate: ' + date +
      '\nTime: ' + time + '\nNotes: ' + (notes || 'None provided') +
      '\n\nThe appointment record is saved in the clinic appointment system.\n\n' + CLINIC_NAME;
    const patientSubject = (xray ? 'Digital X-ray Appointment Request Received — ' : 'Appointment Request Received — ') + CLINIC_NAME;
    const patientBody =
      'Dear ' + patientName + ',\n\nThank you for requesting ' +
      (xray ? 'a Digital X-ray appointment' : 'an appointment') + ' with our clinic. ' +
      'We have received and recorded your request. The clinic team will contact you if any further confirmation is needed.\n\n' +
      (xray ? 'DIGITAL X-RAY APPOINTMENT DETAILS\n' : 'APPOINTMENT DETAILS\n') +
      'Service: ' + service + '\nDate: ' + date + '\nTime: ' + time +
      '\n\nClinic address: ' + CLINIC_ADDRESS +
      '\n\nRegards,\nPatient Care Team\n' + CLINIC_NAME;
    const outcomes = { clinicSent: false, patientSent: false };
    const errors = [];
    let outcomeUnknown = false;
    try { outcomes.clinicSent = await deliver(accessToken, appointmentId, 'clinic', ADMIN_EMAIL, clinicSubject, clinicBody, patientEmail); }
    catch (error) { if (error.deliveryUnknown) outcomeUnknown = true; errors.push('Clinic notification: ' + error.message); }
    try { outcomes.patientSent = await deliver(accessToken, appointmentId, 'patient', patientEmail, patientSubject, patientBody, ADMIN_EMAIL); }
    catch (error) { if (error.deliveryUnknown) outcomeUnknown = true; errors.push('Patient receipt: ' + error.message); }
    if (outcomes.clinicSent && outcomes.patientSent) return json(res, 200, { status: 'success', ...outcomes, message: 'Both appointment emails were accepted by Gmail.' });
    return json(res, 502, { status: 'error', ...outcomes, outcomeUnknown, message: errors.join(' ') || 'One or more appointment emails could not be sent.' });
  } catch (error) {
    console.error('Appointment Gmail delivery failed:', error.message);
    return json(res, 503, { status: 'error', message: error.message || 'Email service temporarily unavailable.' });
  }
};