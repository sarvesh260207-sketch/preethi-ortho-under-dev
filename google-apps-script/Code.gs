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
    if (data.website) return jsonResponse({status:"success",message:"Request received."});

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

    if (!isValidEmail(appointment.email) || !/^(?:\+?91[ -]?)?[6-9]\d{9}$/.test(appointment.phone) || appointment.name.length < 2 || appointment.notes.length > 1000) {
      throw new Error("Please check the patient name, email, phone number and notes.");
    }

    validateAppointmentDate(appointment.date);
    validateAppointmentTime(appointment.time, appointment.service);
    enforceRateLimit(appointment.email, appointment.phone);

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
        "Appointment details received and recorded. The clinic has been notified and an email has been sent to the patient."
    });

  } catch (error) {
    console.error("Appointment submission failed: " + String(error && error.message || "unknown").slice(0,300));
    return jsonResponse({status:"error",message:"Unable to process this booking. Please check the details and try again."});
  }
}

function sendClinicNotification(a) {
  const subject =
    "Confirmed Appointment — " + a.name + " (" + a.service + ")";

  const body =
    "A new appointment has been successfully booked through the clinic website.\n\n" +
    "PATIENT DETAILS\n" +
    "Name: " + a.name + "\n" +
    "Email: " + a.email + "\n" +
    "Phone: " + a.phone + "\n\n" +
    "APPOINTMENT DETAILS\n" +
    "Department / Service: " + a.service + "\n" +
    "Preferred date: " + a.date + "\n" +
    "Preferred time: " + a.time + "\n" +
    "Symptoms / Notes: " + (a.notes || "None provided") + "\n\n" +
    "BOOKING STATUS\n" +
    "This appointment is confirmed and recorded in the clinic appointment system.\n\n" +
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
  const subject = "Appointment Confirmation — " + CLINIC_NAME;

  const body =
    "Dear " + a.name + ",\n\n" +
    "Thank you for booking with " + CLINIC_NAME + ".\n\n" +
    "APPOINTMENT CONFIRMATION\n" +
    "Department / Service: " + a.service + "\n" +
    "Preferred date: " + a.date + "\n" +
    "Preferred time: " + a.time + "\n\n" +
    "Your appointment details have been successfully received and recorded in our clinic appointment system. Please keep this email for your reference.\n\n" +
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
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function jsonResponse(value) {
  return ContentService
    .createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function validateAppointmentDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Invalid appointment date.");
  var parts = value.split("-").map(Number);
  var date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (date.getUTCFullYear() !== parts[0] || date.getUTCMonth() !== parts[1] - 1 || date.getUTCDate() !== parts[2]) {
    throw new Error("Invalid appointment date.");
  }
  var todayIndia = Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd");
  if (value < todayIndia) throw new Error("Past dates cannot be booked.");
  if (date.getUTCDay() !== 0) throw new Error("Online appointments are available on Sundays only. Walk-ins are welcome on other days.");
}
function validateAppointmentTime(value, service) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error("Invalid appointment time.");
  }

  var parts = value.split(":").map(Number);
  var minutes = parts[0] * 60 + parts[1];
  var isXray = /x-?ray/i.test(String(service || ""));
  var earliest = isXray ? 17 * 60 : 16 * 60;
  var closing = 22 * 60;

  if (minutes < earliest || minutes >= closing) {
    throw new Error(
      isXray
        ? "Digital X-ray appointments are available between 5:00 PM and 10:00 PM."
        : "Appointments are available between 4:00 PM and 10:00 PM."
    );
  }

  if (minutes % 30 !== 0) {
    throw new Error("Please choose an available 30-minute appointment slot.");
  }
}

function enforceRateLimit(email, phone) {
  var cache=CacheService.getScriptCache(), lock=LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    var keys=["e:"+Utilities.base64EncodeWebSafe(email.toLowerCase()),"p:"+Utilities.base64EncodeWebSafe(phone.replace(/\D/g,""))];
    if(keys.some(function(k){return !!cache.get(k);})) throw new Error("Please wait before submitting another booking.");
    keys.forEach(function(k){cache.put(k,"1",90);});
  } finally {lock.releaseLock();}
}
