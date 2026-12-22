import { Injectable, Logger } from '@nestjs/common';
import * as puppeteer from 'puppeteer';

export interface EmployeeJourneyRecord {
  serialNo: number;
  id: string | null;
  employeeUuid: string;
  employeeId: string;
  employeeName: string;
  departmentName: string;
  subDepartmentName?: string | null;
  date: string;
  dateFormatted: string;
  day: string;
  checkIn?: Date | string | null;
  checkInFormatted: string;
  checkOut?: Date | string | null;
  checkOutFormatted: string;
  workingHours: number | null;
  workingMinutes: number | null;
  workingHoursFormatted: string;
  lateMinutes: number;
  checkInStatus: string;
  earlyCheckoutMinutes: number;
  overtimeMinutes: number;
  warningLetterIssued: boolean;
  warningLetterAcknowledged?: boolean;
  warningLetterStatus: string;
  remarks: string;
  notes?: string | null;
  status: string;
}

export interface EmployeeJourneySummary {
  totalDays: number;
  employeeCount: number;
  present: number;
  absent: number;
  lateDays: number;
  earlyCheckouts: number;
  leaves: number;
  holidays: number;
  weeklyOffs: number;
  warningLettersIssued: number;
  totalWorkingMinutes: number;
  totalOvertimeMinutes: number;
}

export interface EmployeeJourneyReportData {
  dateFrom: string;
  dateTo: string;
  dateFromFormatted: string;
  dateToFormatted: string;
  summary: EmployeeJourneySummary;
  records: EmployeeJourneyRecord[];
  employee?: {
    id: string;
    employeeId: string;
    employeeName: string;
  };
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMinutesAsHHMM(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes || 0));
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  return `${hrs}:${String(mins).padStart(2, '0')}`;
}

@Injectable()
export class AttendanceJourneyExportService {
  private readonly logger = new Logger(AttendanceJourneyExportService.name);

  buildHtmlReport(reportData: EmployeeJourneyReportData): string {
    const records = reportData.records || [];
    const summary = reportData.summary;

    const rowsHtml =
      records.length === 0
        ? `<tr><td colspan="15" style="text-align:center; padding:18px; color:#64748b;">No attendance records found for the selected period.</td></tr>`
        : records
          .map((r) => {
            const lateHighlight =
              r.lateMinutes > 0
                ? 'background-color:#ffff00; color:#dc2626; font-weight:700;'
                : '';
            const earlyHighlight =
              r.earlyCheckoutMinutes > 0
                ? 'background-color:#ffff00; color:#dc2626; font-weight:700;'
                : '';
            const warningHighlight = r.warningLetterIssued
              ? r.warningLetterAcknowledged
                ? 'background-color:#dcfce7; color:#166534; font-weight:700;'
                : 'background-color:#ffff00; color:#dc2626; font-weight:700;'
              : '';

            const statusLower = (r.status || '').toLowerCase();
            let rowBg = '';
            if (statusLower === 'absent') {
              rowBg = 'background-color:#fef2f2;';
            } else if (statusLower === 'holiday') {
              rowBg = 'background-color:#faf5ff;';
            } else if (
              statusLower === 'weekly-off' ||
              statusLower === 'weekend'
            ) {
              rowBg = 'background-color:#f8fafc;';
            } else if (statusLower === 'leave' || statusLower === 'on-leave') {
              rowBg = 'background-color:#eff6ff;';
            }

            return `
                <tr style="${rowBg}">
                  <td class="center nowrap">${escapeHtml(r.employeeId)}</td>
                  <td class="left nowrap">${escapeHtml(r.employeeName)}</td>
                  <td class="center nowrap">${escapeHtml(r.departmentName || '-')}</td>
                  <td class="center nowrap">${escapeHtml(r.dateFormatted)}</td>
                  <td class="center nowrap">${escapeHtml(r.day)}</td>
                  <td class="center nowrap">${escapeHtml(r.checkInFormatted)}</td>
                  <td class="center nowrap">${escapeHtml(r.checkOutFormatted)}</td>
                  <td class="center nowrap">${escapeHtml(r.workingHoursFormatted)}</td>
                  <td class="center nowrap" style="${lateHighlight}">${r.lateMinutes}</td>
                  <td class="center nowrap">${escapeHtml(r.checkInStatus)}</td>
                  <td class="center nowrap" style="${earlyHighlight}">${r.earlyCheckoutMinutes}</td>
                  <td class="center nowrap">${r.overtimeMinutes}</td>
                  <td class="center nowrap" style="${warningHighlight}">${escapeHtml(r.warningLetterStatus)}</td>
                  <td class="left">${escapeHtml(r.remarks || '')}</td>
                  <td class="left">${escapeHtml(r.notes || '')}</td>
                </tr>
              `;
          })
          .join('');

    const scopeLabel = reportData.employee
      ? `${escapeHtml(reportData.employee.employeeName)} (${escapeHtml(reportData.employee.employeeId)})`
      : summary.employeeCount === 1 && records[0]
        ? `${escapeHtml(records[0].employeeName)} (${escapeHtml(records[0].employeeId)})`
        : `${summary.employeeCount} Employees`;

    return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8" />
        <style>
          @page { size: A4 landscape; margin: 8mm; }
          * { box-sizing: border-box; }
          body {
            font-family: 'Segoe UI', Calibri, Arial, sans-serif;
            font-size: 9px;
            color: #0f172a;
            margin: 0;
            padding: 0;
            background: #ffffff;
          }
          .banner {
            background-color: #1b3e6f;
            color: #ffffff;
            text-align: center;
            font-size: 14px;
            font-weight: 700;
            letter-spacing: 0.6px;
            padding: 7px 12px;
            text-transform: uppercase;
            border: 1px solid #0f294a;
          }
          .meta-bar {
            display: flex;
            flex-wrap: wrap;
            justify-content: space-between;
            align-items: center;
            gap: 8px;
            padding: 6px 10px;
            background-color: #f1f5f9;
            border-left: 1px solid #94a3b8;
            border-right: 1px solid #94a3b8;
            border-bottom: 1px solid #94a3b8;
            font-size: 8.5px;
          }
          .meta-group {
            display: flex;
            flex-wrap: wrap;
            gap: 12px;
          }
          .meta-item strong {
            color: #1b3e6f;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            table-layout: auto;
          }
          thead {
            display: table-header-group;
          }
          tr {
            page-break-inside: avoid;
          }
          th, td {
            border: 1px solid #94a3b8;
            padding: 4px 5px;
            font-size: 8.2px;
            vertical-align: middle;
          }
          thead th {
            background-color: #f8fafc;
            color: #0f172a;
            font-weight: 700;
            text-align: center;
            border-bottom: 1.5px solid #475569;
            white-space: nowrap;
          }
          td.center { text-align: center; }
          td.left { text-align: left; }
          td.nowrap { white-space: nowrap; }
          tfoot td {
            background-color: #f1f5f9;
            font-weight: 700;
            border-top: 1.5px solid #475569;
          }
        </style>
      </head>
      <body>
        <div class="banner">IVAR - EMPLOYEE ATTENDANCE JOURNEY</div>
        <div class="meta-bar">
          <div class="meta-group">
            <span class="meta-item"><strong>Scope:</strong> ${scopeLabel}</span>
            <span class="meta-item"><strong>Period:</strong> ${escapeHtml(reportData.dateFromFormatted)} to ${escapeHtml(reportData.dateToFormatted)}</span>
            <span class="meta-item"><strong>Days:</strong> ${summary.totalDays}</span>
          </div>
          <div class="meta-group">
            <span class="meta-item"><strong>Present:</strong> ${summary.present}</span>
            <span class="meta-item"><strong>Absent:</strong> ${summary.absent}</span>
            <span class="meta-item"><strong>Late:</strong> ${summary.lateDays}</span>
            <span class="meta-item"><strong>Leave:</strong> ${summary.leaves}</span>
            <span class="meta-item"><strong>Holiday:</strong> ${summary.holidays}</span>
            <span class="meta-item"><strong>Off:</strong> ${summary.weeklyOffs}</span>
            <span class="meta-item"><strong>Warnings:</strong> ${summary.warningLettersIssued}</span>
            <span class="meta-item"><strong>Total Hours:</strong> ${formatMinutesAsHHMM(summary.totalWorkingMinutes)}</span>
            <span class="meta-item"><strong>OT (Min):</strong> ${summary.totalOvertimeMinutes}</span>
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th>Employee ID</th>
              <th>Employee Name</th>
              <th>Department</th>
              <th>Date</th>
              <th>Day</th>
              <th>Check In</th>
              <th>Check Out</th>
              <th>Working Hours</th>
              <th>Late Minutes</th>
              <th>Check-in Status</th>
              <th>Early Checkout (Min)</th>
              <th>Overtime (Min)</th>
              <th>Warning Letter Status</th>
              <th>Remarks</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="7" class="left">Totals (${records.length} rows)</td>
              <td class="center nowrap">${formatMinutesAsHHMM(summary.totalWorkingMinutes)}</td>
              <td class="center nowrap">${summary.lateDays} late(s)</td>
              <td class="center nowrap">${summary.present} present</td>
              <td class="center nowrap">${summary.earlyCheckouts} early</td>
              <td class="center nowrap">${summary.totalOvertimeMinutes}</td>
              <td class="center nowrap">${summary.warningLettersIssued} issued</td>
              <td colspan="2" class="left">Generated on ${escapeHtml(new Date().toISOString().slice(0, 10))}</td>
            </tr>
          </tfoot>
        </table>
      </body>
      </html>
    `;
  }

  async generateJourneyPdfBuffer(
    reportData: EmployeeJourneyReportData,
  ): Promise<Buffer> {
    const launchArgs =
      process.platform === 'linux'
        ? [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--no-first-run',
          '--no-zygote',
        ]
        : [];

    const browser = await puppeteer.launch({
      headless: true,
      args: launchArgs,
    });

    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(30000);
      page.setDefaultNavigationTimeout(30000);

      const html = this.buildHtmlReport(reportData);
      await page.setContent(html, { waitUntil: 'domcontentloaded' });

      const pdfBytes = await page.pdf({
        format: 'A4',
        landscape: true,
        printBackground: true,
        margin: { top: '8mm', right: '8mm', bottom: '8mm', left: '8mm' },
      });

      return Buffer.from(pdfBytes);
    } catch (error: any) {
      this.logger.error(
        `Failed to generate employee journey PDF: ${error?.message || error}`,
      );
      throw error;
    } finally {
      await browser.close();
    }
  }

  buildDownloadFilename(reportData: EmployeeJourneyReportData): string {
    const sanitize = (str: string) =>
      str.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    const empCode =
      reportData.employee?.employeeId ||
      (reportData.summary.employeeCount === 1 && reportData.records[0]
        ? reportData.records[0].employeeId
        : 'all_employees');
    return `employee-journey-${sanitize(empCode || 'report')}_${reportData.dateFrom}_to_${reportData.dateTo}.pdf`;
  }
}

