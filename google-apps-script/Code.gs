/**
 * Preethi Ortho and Diabetes Care — appointment request endpoint
 *
 * Deploy as a Google Apps Script Web App:
 * Execute as: Me
 * Who has access: Anyone
 *
 * Website sends JSON fields: name, email, phone, service, date, time, notes.
 */

const ADMIN_EMAIL = "preethiod2026@gmail.com";
const CLINIC_NAME = "Preethi Ortho and Diabetes Care";
const CLINIC_ADDRESS = "77, Radha Nagar Main Rd, Srinivasapuram, Chromepet, Tambaram, Tamil Nadu 600044";

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      throw new Error("No appointment details were received.");
    }

    const data = JSON.parse(e.postData.contents);
    const name = String(data.name || "").trim();
    const email = String(data.email || "").trim();
    const phone = String(data.phone || "").trim();
    const service = String(data.service || "General Consultation").trim();
    const date = String(data.date || "").trim();
    const time = String(data.time || "").trim();
    const notes = String(data.notes || "").trim();

    if (!name || !email || !phone || !date || !time) {
      throw new Error("Please provide name, email, phone, preferred date and preferred time.");
    }
    if (!isValidEmail(email)) {
      throw new Error("Please provide a valid patient email address.");
    }

    // Log to the active spreadsheet when this script is spreadsheet-bound.
    logToSheet(name, email, phone, service, date, time, notes);

    sendAdminEmail(name, email, phone, service, date, time, notes);
    sendPatientEmail(name, email, service, date, time);

    return jsonResponse({
      status: "success",
      message: "Appointment request received. The clinic will contact the patient to confirm the slot."
    });
  } catch (err) {
    console.error(err);
    return jsonResponse({ status: "error", message: err.message || String(err) });
  }
}

function sendAdminEmail(name, email, phone, service, date, time, notes) {
  const subject = "New Appointment Request: " + name + " — " + service;
  const body =
    "A new appointment request was submitted through the clinic website.\n\n" +
    "Patient name: " + name + "\n" +
    "Patient email: " + email + "\n" +
    "Phone: " + phone + "\n" +
    "Department: " + service + "\n" +
    "Preferred date: " + date + "\n" +
    "Preferred time: " + time + "\n" +
    "Notes: " + (notes || "None provided") + "\n\n" +
    "Please contact the patient to review and confirm the requested slot. " +
    "This is an appointment request, not a confirmed booking.\n\n" +
    CLINIC_NAME;

  MailApp.sendEmail({
    to: ADMIN_EMAIL,
    subject: subject,
    body: body,
    name: CLINIC_NAME + " Website"
  });
}

function sendPatientEmail(name, email, service, date, time) {
  const subject = "Appointment Request Received — " + CLINIC_NAME;
  const body =
    "Dear " + name + ",\n\n" +
    "Thank you for contacting " + CLINIC_NAME + ". We have received your appointment request with the following details:\n\n" +
    "Department: " + service + "\n" +
    "Preferred date: " + date + "\n" +
    "Preferred time: " + time + "\n\n" +
    "This email confirms receipt of your request only; your appointment is not yet confirmed. " +
    "Our clinic team will contact you to review availability and confirm the slot.\n\n" +
    "Clinic address: " + CLINIC_ADDRESS + "\n\n" +
    "Regards,\nPatient Care Team\n" + CLINIC_NAME;

  MailApp.sendEmail({
    to: email,
    subject: subject,
    body: body,
    name: CLINIC_NAME
  });
}

function logToSheet(name, email, phone, service, date, time, notes) {
  try {
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    if (!spreadsheet) return; // No spreadsheet attached: email notifications still work.

    let sheet = spreadsheet.getSheetByName("Appointments");
    if (!sheet) {
      sheet = spreadsheet.insertSheet("Appointments");
      sheet.appendRow([
        "Timestamp", "Patient Name", "Email", "Phone",
        "Service", "Preferred Date", "Preferred Time", "Notes"
      ]);
    }
    sheet.appendRow([new Date(), name, email, phone, service, date, time, notes]);
  } catch (err) {
    console.error("Sheet logging skipped: " + err.message);
  }
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function jsonResponse(value) {
  return ContentService
    .createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
