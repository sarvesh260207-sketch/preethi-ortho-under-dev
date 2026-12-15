/**
 * Preethi Ortho and Diabetes Care — appointment booking email service
 *
 * Deploy this project as a Web App:
 *   Execute as: Me
 *   Who has access: Anyone
 *
 * Website JSON fields:
 *   name, email, phone, service, date, time, notes
 *
 * Clinic booking notifications ALWAYS go to ADMIN_EMAIL.
 * Patient receipts go to the email address supplied in the booking form.
 */

const ADMIN_EMAIL = "preethiod2026@gmail.com";
const CLINIC_NAME = "Preethi Ortho and Diabetes Care";
const CLINIC_ADDRESS =
  "77, Radha Nagar Main Rd, Srinivasapuram, Chromepet, Tambaram, Tamil Nadu 600044";

function doGet() {
  return jsonResponse({
    status: "success",
    service: "Preethi Ortho appointment service",
    message: "The booking endpoint is active."
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      throw new Error("No appointment details were received.");
    }

    const data = JSON.parse(e.postData.contents);

    const appointment = {
      name: clean(data.name, 100),
      email: clean(data.email, 254).toLowerCase(),
      phone: clean(data.phone, 18),
      service: clean(data.service || "General Consultation", 120),
      date: clean(data.date, 30),
      time: clean(data.time, 60),
      notes: clean(data.notes, 1000)
    };

    if (
      !appointment.name ||
      !appointment.email ||
      !appointment.phone ||
      !appointment.date ||
      !appointment.time
    ) {
      throw new Error(
        "Please provide your name, email, phone number, preferred date and preferred time."
      );
    }

    if (!isValidEmail(appointment.email)) {
      throw new Error("Please enter a valid patient email address.");
    }

    // Save the request when this Apps Script is linked to a spreadsheet.
    // Email notifications continue to work if no spreadsheet is attached.
    logToSheet(appointment);

    // Clinic-side notification is always delivered to ADMIN_EMAIL.
    sendClinicNotification(appointment);

    // Patient receipt is delivered to the email entered in the form.
    sendPatientReceipt(appointment);

    return jsonResponse({
      status: "success",
      message:
        "Appointment request received. The clinic has been notified and a receipt has been emailed to the patient."
    });

  } catch (error) {
    console.error("Appointment submission failed: " + error.message);
    return jsonResponse({
      status: "error",
      message: error.message || "Unable to process the appointment request."
    });
  }
}

function sendClinicNotification(a) {
  const subject =
    "New Appointment Request — " + a.name + " (" + a.service + ")";

  const body =
    "A new appointment request was submitted through the clinic website.\n\n" +
    "PATIENT DETAILS\n" +
    "Name: " + a.name + "\n" +
    "Email: " + a.email + "\n" +
    "Phone: " + a.phone + "\n\n" +
    "APPOINTMENT DETAILS\n" +
    "Department / Service: " + a.service + "\n" +
    "Preferred date: " + a.date + "\n" +
    "Preferred time: " + a.time + "\n" +
    "Symptoms / Notes: " + (a.notes || "None provided") + "\n\n" +
    "ACTION REQUIRED\n" +
    "Please contact the patient to check availability and confirm the slot. " +
    "This is a booking request, not a confirmed appointment.\n\n" +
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
  const subject = "We received your appointment request — " + CLINIC_NAME;

  const body =
    "Dear " + a.name + ",\n\n" +
    "Thank you for contacting " + CLINIC_NAME + ". " +
    "We have received your appointment request.\n\n" +
    "YOUR REQUEST\n" +
    "Department / Service: " + a.service + "\n" +
    "Preferred date: " + a.date + "\n" +
    "Preferred time: " + a.time + "\n\n" +
    "This email confirms receipt of your request only. Your appointment is " +
    "not confirmed yet. Our clinic team will contact you after checking availability.\n\n" +
    "Clinic address: " + CLINIC_ADDRESS + "\n\n" +
    "Regards,\nPatient Care Team\n" + CLINIC_NAME;

  MailApp.sendEmail({
    to: a.email,
    replyTo: ADMIN_EMAIL,
    subject: subject,
    body: body,
    name: CLINIC_NAME
  });
}

function logToSheet(a) {
  try {
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    if (!spreadsheet) return;

    let sheet = spreadsheet.getSheetByName("Appointments");

    if (!sheet) {
      sheet = spreadsheet.insertSheet("Appointments");
      sheet.appendRow([
        "Timestamp",
        "Patient Name",
        "Patient Email",
        "Phone",
        "Service",
        "Preferred Date",
        "Preferred Time",
        "Notes"
      ]);
    }

    sheet.appendRow([
      new Date(),
      a.name,
      a.email,
      a.phone,
      a.service,
      a.date,
      a.time,
      a.notes
    ]);
  } catch (error) {
    // A sheet issue must not prevent the email notifications.
    console.error("Appointment sheet logging skipped: " + error.message);
  }
}

function clean(value, maxLength) {
  return String(value == null ? "" : value)
    .replace(/[\\r\\n\\t]+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function isValidEmail(email) {
  return /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email);
}

function jsonResponse(value) {
  return ContentService
    .createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
