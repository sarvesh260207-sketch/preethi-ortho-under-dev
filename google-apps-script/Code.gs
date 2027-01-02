/**
 * Preethi Ortho and Diabetes Care — appointment email service
 *
 * The website saves the appointment to the company Supabase project first.
 * This endpoint sends the clinic notification and patient receipt.
 *
 * Deploy as Web App: Execute as Me; access Anyone.
 */

const ADMIN_EMAIL = "preethiod2026@gmail.com";
const CLINIC_NAME = "Preethi Ortho and Diabetes Care";
const CLINIC_ADDRESS =
  "77, Radha Nagar Main Rd, Srinivasapuram, Chromepet, Tambaram, Tamil Nadu 600044";
const TIME_ZONE = "Asia/Kolkata";

function doGet() {
  return jsonResponse({
    status: "success",
    service: "Preethi Ortho appointment email service",
    message: "The booking email endpoint is active."
  });
}

function doPost(e) {
  if (!e || !e.postData || !e.postData.contents) {
    return jsonResponse({ status: "error", message: "No appointment details were received." });
  }

  try {
    var data = JSON.parse(e.postData.contents || "{}");

    var appointment = {
      name: clean(data.name, 100),
      email: clean(data.email, 254).toLowerCase(),
      phone: clean(data.phone, 18),
      service: clean(data.service || "General Consultation", 120),
      date: clean(data.date, 10),
      time: clean(data.time, 5),
      notes: clean(data.notes, 1000)
    };

    validateAppointment(appointment);

    // Stable per-booking key: a retry can send whichever recipient did not
    // receive their first attempt without resending the successful email.
    var digest = appointmentDigest(appointment);
    var props = PropertiesService.getScriptProperties();
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);

    var clinicSent = props.getProperty("booking_" + digest + "_clinic") === "sent";
    var patientSent = props.getProperty("booking_" + digest + "_patient") === "sent";
    var clinicError = "";
    var patientError = "";

    try {
      if (!clinicSent) {
        try {
          sendClinicNotification(appointment);
          props.setProperty("booking_" + digest + "_clinic", "sent");
          clinicSent = true;
        } catch (err) {
          clinicError = safeError(err);
          console.error("Clinic email failed: " + clinicError);
        }
      }

      if (!patientSent) {
        try {
          sendPatientReceipt(appointment);
          props.setProperty("booking_" + digest + "_patient", "sent");
          patientSent = true;
        } catch (err) {
          patientError = safeError(err);
          console.error("Patient email failed: " + patientError);
        }
      }
    } finally {
      lock.releaseLock();
    }

    if (clinicSent && patientSent) {
      // Optional Google Sheet audit trail. Supabase remains the appointment
      // system of record; sheet logging must never block email delivery.
      logToSheetOnce(digest, appointment);
      return jsonResponse({
        status: "success",
        clinicSent: true,
        patientSent: true,
        message: "Both appointment emails were accepted by the mail service."
      });
    }

    return jsonResponse({
      status: "error",
      clinicSent: clinicSent,
      patientSent: patientSent,
      clinicError: clinicError,
      patientError: patientError,
      message: "The appointment is saved, but one or more confirmation emails could not be sent. Please retry."
    });

  } catch (error) {
    console.error("Appointment submission failed: " + safeError(error));
    return jsonResponse({
      status: "error",
      message: "Unable to process the appointment email request. Please check the details and try again."
    });
  }
}

function validateAppointment(a) {
  if (!a.name || a.name.length < 2 || !a.email || !a.phone || !a.date || !a.time) {
    throw new Error("Required appointment details are missing.");
  }
  if (!isValidEmail(a.email)) throw new Error("Invalid patient email address.");
  if (!/^(?:\+?91[ -]?)?[6-9]\d{9}$/.test(a.phone)) throw new Error("Invalid Indian phone number.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw new Error("Invalid appointment date.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(a.time)) throw new Error("Invalid appointment time.");

  var parts = a.date.split("-").map(Number);
  var date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (date.getUTCFullYear() !== parts[0] ||
      date.getUTCMonth() !== parts[1] - 1 ||
      date.getUTCDate() !== parts[2]) {
    throw new Error("Invalid appointment date.");
  }

  var todayIndia = Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd");
  if (a.date < todayIndia) throw new Error("Past dates cannot be booked.");
  if (date.getUTCDay() === 0) {
    throw new Error("Online appointments are not available on Sundays. Please choose Monday to Saturday.");
  }

  var timeParts = a.time.split(":").map(Number);
  var minutes = timeParts[0] * 60 + timeParts[1];
  var isXray = /x-?ray/i.test(a.service);
  var earliest = isXray ? 17 * 60 : 16 * 60;
  var closing = 22 * 60;

  if (minutes < earliest || minutes >= closing || minutes % 30 !== 0) {
    throw new Error(isXray
      ? "Digital X-ray appointments are available from 5:00 PM to 9:30 PM."
      : "Appointments are available from 4:00 PM to 9:30 PM.");
  }
}

function sendClinicNotification(a) {
  var isXray = /x-?ray/i.test(a.service);
  var subject = (isXray ? "Digital X-ray Appointment Request — " : "New Appointment Request — ") +
    a.name + " (" + a.service + ")";
  var body =
    (isXray
      ? "A new DIGITAL X-RAY appointment request has been saved through the clinic website.\\n\\n"
      : "A new appointment has been saved through the clinic website.\\n\\n") +
    "PATIENT DETAILS\\n" +
    "Name: " + a.name + "\\n" +
    "Email: " + a.email + "\\n" +
    "Phone: " + a.phone + "\\n\\n" +
    "APPOINTMENT DETAILS\\n" +
    "Service: " + a.service + "\\n" +
    "Date: " + a.date + "\\n" +
    "Time: " + a.time + "\\n" +
    "Notes: " + (a.notes || "None provided") + "\\n\\n" +
    "The appointment record was saved by the website to the clinic appointment system.\\n\\n" +
    CLINIC_NAME;

  MailApp.sendEmail({
    to: ADMIN_EMAIL,
    replyTo: a.email,
    subject: subject,
    body: body,
    name: CLINIC_NAME + " Website"
  });
}

function sendPatientReceipt(a) {
  var isXray = /x-?ray/i.test(a.service);
  var subject = (isXray ? "Digital X-ray Appointment Request Received — " : "Appointment Request Received — ") +
    CLINIC_NAME;
  var body =
    "Dear " + a.name + ",\\n\\n" +
    "Thank you for requesting " + (isXray ? "a Digital X-ray appointment" : "an appointment") +
    " with " + CLINIC_NAME + ". We have received and recorded your request. The clinic team will contact you if any further confirmation is needed.\\n\\n" +
    (isXray ? "DIGITAL X-RAY APPOINTMENT DETAILS\\n" : "APPOINTMENT DETAILS\\n") +
    "Service: " + a.service + "\\n" +
    "Date: " + a.date + "\\n" +
    "Time: " + a.time + "\\n\\n" +
    "Clinic address: " + CLINIC_ADDRESS + "\\n\\n" +
    "If you do not see this email, please check your Spam or Junk folder.\\n\\n" +
    "Regards,\\nPatient Care Team\\n" + CLINIC_NAME;

  MailApp.sendEmail({
    to: a.email,
    replyTo: ADMIN_EMAIL,
    subject: subject,
    body: body,
    name: CLINIC_NAME
  });
}

function logToSheetOnce(digest, a) {
  var props = PropertiesService.getScriptProperties();
  var key = "booking_" + digest + "_sheet";
  if (props.getProperty(key) === "logged") return;

  try {
    var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    if (!spreadsheet) return;
    var sheet = spreadsheet.getSheetByName("Appointments");
    if (!sheet) {
      sheet = spreadsheet.insertSheet("Appointments");
      sheet.appendRow([
        "Timestamp", "Patient Name", "Patient Email", "Phone",
        "Service", "Preferred Date", "Preferred Time", "Notes"
      ]);
    }
    sheet.appendRow([new Date(), a.name, a.email, a.phone, a.service, a.date, a.time, a.notes]);
    props.setProperty(key, "logged");
  } catch (error) {
    console.error("Optional sheet logging skipped: " + safeError(error));
  }
}

function appointmentDigest(a) {
  var raw = [a.name.toLowerCase(), a.email, a.phone.replace(/\D/g, ""), a.service.toLowerCase(), a.date, a.time].join("|");
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, "");
}

function clean(value, maxLength) {
  return String(value == null ? "" : value)
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function safeError(error) {
  return String(error && error.message ? error.message : error || "Unknown error").slice(0, 300);
}

function jsonResponse(value) {
  return ContentService
    .createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function testEmailService() {
  var remaining = MailApp.getRemainingDailyQuota();
  if (remaining < 1) throw new Error("No email quota remains today.");
  MailApp.sendEmail({
    to: ADMIN_EMAIL,
    subject: "Preethi Ortho email service test",
    body: "The Preethi Ortho appointment email service test completed successfully.",
    name: CLINIC_NAME
  });
  return "Test email accepted. Remaining recipient quota: " + (remaining - 1);
}
