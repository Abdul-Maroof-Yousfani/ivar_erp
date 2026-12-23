import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import type { Queue } from 'bull';
import * as fs from 'fs';
import * as path from 'path';
import PDFDocument from 'pdfkit';
import { v4 as uuidv4 } from 'uuid';
import { PrismaService } from '../database/prisma.service';
import { UploadService } from '../upload/upload.service';

export interface QueueEmployeeJourneyExportOptions {
  userId: string;
  employeeId?: string;
  departmentId?: string;
  subDepartmentId?: string;
  allEmployees?: boolean;
  dateFrom?: string;
  dateTo?: string;
  yearMonth?: string;
  status?: string;
  format: 'pdf' | 'csv';
}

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

  constructor(
    @Optional()
    @InjectQueue('attendance-journey-export')
    private readonly exportQueue?: Queue,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly uploadService?: UploadService,
  ) {}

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
    return new Promise<Buffer>((resolve, reject) => {
      try {
        const doc = new PDFDocument({
          size: 'A4',
          layout: 'landscape',
          margin: 18,
          bufferPages: true,
        });

        const chunks: Buffer[] = [];
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', (err: Error) => {
          this.logger.error(
            `Failed to generate employee journey PDF: ${err?.message || err}`,
          );
          reject(err);
        });

        const startX = 18;
        const pageWidth = doc.page.width - startX * 2; // ~805.89 on A4 landscape
        const bottomLimit = doc.page.height - 28;
        const records = reportData.records || [];
        const summary = reportData.summary;

        const columns: Array<{
          key: string;
          label: string;
          width: number;
          align: 'left' | 'center';
        }> = [
          { key: 'employeeId', label: 'Employee ID', width: 48, align: 'center' },
          { key: 'employeeName', label: 'Employee Name', width: 66, align: 'left' },
          { key: 'departmentName', label: 'Department', width: 46, align: 'center' },
          { key: 'dateFormatted', label: 'Date', width: 52, align: 'center' },
          { key: 'day', label: 'Day', width: 46, align: 'center' },
          { key: 'checkInFormatted', label: 'Check In', width: 42, align: 'center' },
          { key: 'checkOutFormatted', label: 'Check Out', width: 42, align: 'center' },
          { key: 'workingHoursFormatted', label: 'Working\nHours', width: 38, align: 'center' },
          { key: 'lateMinutes', label: 'Late\nMinutes', width: 36, align: 'center' },
          { key: 'checkInStatus', label: 'Check-in\nStatus', width: 56, align: 'center' },
          { key: 'earlyCheckoutMinutes', label: 'Early\nCheckout\n(Min)', width: 44, align: 'center' },
          { key: 'overtimeMinutes', label: 'Overtime\n(Min)', width: 38, align: 'center' },
          { key: 'warningLetterStatus', label: 'Warning Letter\nStatus', width: 86, align: 'center' },
          { key: 'remarks', label: 'Remarks', width: 86, align: 'left' },
          { key: 'notes', label: 'Notes', width: pageWidth - 726, align: 'left' },
        ];

        const scopeLabel = reportData.employee
          ? `${reportData.employee.employeeName} (${reportData.employee.employeeId})`
          : summary.employeeCount === 1 && records[0]
            ? `${records[0].employeeName} (${records[0].employeeId})`
            : `${summary.employeeCount} Employees`;

        const drawBannerAndMeta = (includeMetaBar: boolean): number => {
          let y = 18;

          // Navy Banner
          doc
            .save()
            .rect(startX, y, pageWidth, 22)
            .fill('#1B3E6F')
            .rect(startX, y, pageWidth, 22)
            .strokeColor('#0F294A')
            .lineWidth(0.75)
            .stroke()
            .restore();

          doc
            .font('Helvetica-Bold')
            .fontSize(10.5)
            .fillColor('#FFFFFF')
            .text('IVAR - EMPLOYEE ATTENDANCE JOURNEY', startX, y + 6, {
              width: pageWidth,
              align: 'center',
            });
          y += 22;

          if (includeMetaBar) {
            const metaHeight = 20;
            doc
              .save()
              .rect(startX, y, pageWidth, metaHeight)
              .fill('#F1F5F9')
              .rect(startX, y, pageWidth, metaHeight)
              .strokeColor('#94A3B8')
              .lineWidth(0.5)
              .stroke()
              .restore();

            const leftText = `Scope: ${scopeLabel}   |   Period: ${reportData.dateFromFormatted} to ${reportData.dateToFormatted}   |   Days: ${summary.totalDays}`;
            const rightText = `Present: ${summary.present}  |  Absent: ${summary.absent}  |  Late: ${summary.lateDays}  |  Leave: ${summary.leaves}  |  Holiday: ${summary.holidays}  |  Off: ${summary.weeklyOffs}  |  Warnings: ${summary.warningLettersIssued}  |  Hours: ${formatMinutesAsHHMM(summary.totalWorkingMinutes)}  |  OT: ${summary.totalOvertimeMinutes}m`;

            doc
              .font('Helvetica-Bold')
              .fontSize(6.5)
              .fillColor('#1B3E6F')
              .text(leftText, startX + 6, y + 6, {
                width: pageWidth * 0.42,
                ellipsis: true,
                lineBreak: false,
              });

            doc
              .font('Helvetica')
              .fontSize(6.5)
              .fillColor('#0F172A')
              .text(rightText, startX + pageWidth * 0.42, y + 6, {
                width: pageWidth * 0.58 - 6,
                align: 'right',
                ellipsis: true,
                lineBreak: false,
              });

            y += metaHeight;
          }

          return y;
        };

        const drawTableHeader = (y: number): number => {
          const headerHeight = 26;
          let x = startX;

          doc
            .save()
            .rect(startX, y, pageWidth, headerHeight)
            .fill('#F8FAFC')
            .restore();

          for (const col of columns) {
            doc
              .save()
              .rect(x, y, col.width, headerHeight)
              .strokeColor('#94A3B8')
              .lineWidth(0.5)
              .stroke()
              .restore();

            doc.font('Helvetica-Bold').fontSize(6.2).fillColor('#0F172A');
            const textH = doc.heightOfString(col.label, {
              width: col.width - 4,
              align: 'center',
            });
            const textY = y + Math.max(2, (headerHeight - textH) / 2);
            doc.text(col.label, x + 2, textY, {
              width: col.width - 4,
              align: 'center',
            });
            x += col.width;
          }

          doc
            .save()
            .moveTo(startX, y + headerHeight)
            .lineTo(startX + pageWidth, y + headerHeight)
            .strokeColor('#475569')
            .lineWidth(1)
            .stroke()
            .restore();

          return y + headerHeight;
        };

        let y = drawBannerAndMeta(true);
        y = drawTableHeader(y);

        if (records.length === 0) {
          const emptyH = 24;
          doc
            .save()
            .rect(startX, y, pageWidth, emptyH)
            .strokeColor('#94A3B8')
            .lineWidth(0.5)
            .stroke()
            .restore();
          doc
            .font('Helvetica')
            .fontSize(8)
            .fillColor('#64748B')
            .text(
              'No attendance records found for the selected period.',
              startX + 4,
              y + 7,
              { width: pageWidth - 8, align: 'center' },
            );
          y += emptyH;
        } else {
          records.forEach((r, idx) => {
            const values: Record<string, string> = {
              employeeId: String(r.employeeId || '-'),
              employeeName: String(r.employeeName || '-'),
              departmentName: String(r.departmentName || '-'),
              dateFormatted: String(r.dateFormatted || '-'),
              day: String(r.day || '-'),
              checkInFormatted: String(r.checkInFormatted || '-'),
              checkOutFormatted: String(r.checkOutFormatted || '-'),
              workingHoursFormatted: String(r.workingHoursFormatted || '-'),
              lateMinutes: String(r.lateMinutes ?? 0),
              checkInStatus: String(r.checkInStatus || '-'),
              earlyCheckoutMinutes: String(r.earlyCheckoutMinutes ?? 0),
              overtimeMinutes: String(r.overtimeMinutes ?? 0),
              warningLetterStatus: String(r.warningLetterStatus || 'Not Issued (Confirm)'),
              remarks: String(r.remarks || ''),
              notes: String(r.notes || ''),
            };

            doc.font('Helvetica').fontSize(6.2);
            let maxTextH = 8;
            for (const col of columns) {
              const txt = values[col.key] || '';
              if (!txt) continue;
              const h = doc.heightOfString(txt, { width: col.width - 4 });
              if (h > maxTextH) maxTextH = h;
            }
            const rowHeight = Math.max(15, Math.ceil(maxTextH) + 6);

            if (y + rowHeight > bottomLimit) {
              doc.addPage();
              y = drawBannerAndMeta(false);
              y = drawTableHeader(y);
            }

            const statusLower = (r.status || '').toLowerCase();
            let rowBg = idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC';
            if (statusLower === 'absent') rowBg = '#FEF2F2';
            else if (statusLower === 'holiday') rowBg = '#FAF5FF';
            else if (statusLower === 'weekly-off' || statusLower === 'weekend') rowBg = '#F8FAFC';
            else if (statusLower === 'leave' || statusLower === 'on-leave') rowBg = '#EFF6FF';

            let x = startX;
            for (const col of columns) {
              let cellBg = rowBg;
              let textColor = '#0F172A';
              let isBold = false;

              if (col.key === 'lateMinutes' && r.lateMinutes > 0) {
                cellBg = '#FFFF00';
                textColor = '#DC2626';
                isBold = true;
              } else if (
                col.key === 'earlyCheckoutMinutes' &&
                r.earlyCheckoutMinutes > 0
              ) {
                cellBg = '#FFFF00';
                textColor = '#DC2626';
                isBold = true;
              } else if (
                col.key === 'warningLetterStatus' &&
                r.warningLetterIssued
              ) {
                if (r.warningLetterAcknowledged) {
                  cellBg = '#DCFCE7';
                  textColor = '#166534';
                } else {
                  cellBg = '#FFFF00';
                  textColor = '#DC2626';
                }
                isBold = true;
              }

              doc
                .save()
                .rect(x, y, col.width, rowHeight)
                .fill(cellBg)
                .rect(x, y, col.width, rowHeight)
                .strokeColor('#94A3B8')
                .lineWidth(0.4)
                .stroke()
                .restore();

              const txt = values[col.key] ?? '';
              if (txt) {
                doc
                  .font(isBold ? 'Helvetica-Bold' : 'Helvetica')
                  .fontSize(6.2)
                  .fillColor(textColor);
                const textH = doc.heightOfString(txt, {
                  width: col.width - 4,
                  align: col.align,
                });
                const textY = y + Math.max(2, (rowHeight - textH) / 2);
                doc.text(txt, x + 2, textY, {
                  width: col.width - 4,
                  align: col.align,
                });
              }

              x += col.width;
            }

            y += rowHeight;
          });
        }

        // Totals Footer Row
        const footerHeight = 18;
        if (y + footerHeight > bottomLimit) {
          doc.addPage();
          y = drawBannerAndMeta(false);
          y = drawTableHeader(y);
        }

        doc
          .save()
          .rect(startX, y, pageWidth, footerHeight)
          .fill('#F1F5F9')
          .rect(startX, y, pageWidth, footerHeight)
          .strokeColor('#475569')
          .lineWidth(0.8)
          .stroke()
          .restore();

        const leftColsWidth = columns
          .slice(0, 7)
          .reduce((acc, c) => acc + c.width, 0);
        const totalsCells: Array<{ width: number; text: string; align: 'left' | 'center' }> = [
          { width: leftColsWidth, text: `Totals (${records.length} rows)`, align: 'left' },
          { width: columns[7].width, text: formatMinutesAsHHMM(summary.totalWorkingMinutes), align: 'center' },
          { width: columns[8].width, text: `${summary.lateDays} late`, align: 'center' },
          { width: columns[9].width, text: `${summary.present} pres.`, align: 'center' },
          { width: columns[10].width, text: `${summary.earlyCheckouts} early`, align: 'center' },
          { width: columns[11].width, text: `${summary.totalOvertimeMinutes}`, align: 'center' },
          { width: columns[12].width, text: `${summary.warningLettersIssued} issued`, align: 'center' },
          {
            width: columns[13].width + columns[14].width,
            text: `Generated on ${new Date().toISOString().slice(0, 10)}`,
            align: 'left',
          },
        ];

        let fx = startX;
        for (const fc of totalsCells) {
          doc
            .save()
            .rect(fx, y, fc.width, footerHeight)
            .strokeColor('#94A3B8')
            .lineWidth(0.4)
            .stroke()
            .restore();

          doc
            .font('Helvetica-Bold')
            .fontSize(6.2)
            .fillColor('#0F172A')
            .text(fc.text, fx + 3, y + 5, {
              width: fc.width - 6,
              align: fc.align,
            });
          fx += fc.width;
        }

        // Page numbers on all pages
        const pageRange = doc.bufferedPageRange();
        for (let i = 0; i < pageRange.count; i++) {
          doc.switchToPage(i);
          doc
            .font('Helvetica')
            .fontSize(6.5)
            .fillColor('#64748B')
            .text(
              `Page ${i + 1} of ${pageRange.count}`,
              startX,
              doc.page.height - 16,
              { width: pageWidth, align: 'right' },
            );
        }

        doc.end();
      } catch (error: any) {
        this.logger.error(
          `Failed to generate employee journey PDF: ${error?.message || error}`,
        );
        reject(error);
      }
    });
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

  buildJourneyCsvBuffer(reportData: EmployeeJourneyReportData): Buffer {
    const records = reportData.records || [];
    const summary = reportData.summary;

    const escapeCsvCell = (value: unknown) => {
      const str = String(value ?? '');
      return `"${str.replace(/"/g, '""')}"`;
    };
    const toCsvRow = (cells: unknown[]) => cells.map(escapeCsvCell).join(',');

    const lines: string[] = [];
    lines.push(
      toCsvRow([
        'IVAR - EMPLOYEE ATTENDANCE JOURNEY',
        `${reportData.dateFromFormatted} to ${reportData.dateToFormatted}`,
        `Employees: ${summary.employeeCount}`,
      ]),
    );
    lines.push(
      toCsvRow([
        'Summary',
        `Present: ${summary.present}`,
        `Absent: ${summary.absent}`,
        `Late: ${summary.lateDays}`,
        `Early Checkouts: ${summary.earlyCheckouts}`,
        `Leaves: ${summary.leaves}`,
        `Holidays: ${summary.holidays}`,
        `Weekly Offs: ${summary.weeklyOffs}`,
        `Warnings: ${summary.warningLettersIssued}`,
        `Total Hours: ${formatMinutesAsHHMM(summary.totalWorkingMinutes)}`,
        `OT (Min): ${summary.totalOvertimeMinutes}`,
      ]),
    );
    lines.push('');
    lines.push(
      toCsvRow([
        'Employee ID',
        'Employee Name',
        'Department',
        'Date',
        'Day',
        'Check In',
        'Check Out',
        'Working Hours',
        'Late Minutes',
        'Check-in Status',
        'Early Checkout (Min)',
        'Overtime (Min)',
        'Warning Letter Status',
        'Remarks',
        'Notes',
      ]),
    );

    for (const r of records) {
      lines.push(
        toCsvRow([
          r.employeeId || '-',
          r.employeeName,
          r.departmentName || '-',
          r.dateFormatted,
          r.day,
          r.checkInFormatted,
          r.checkOutFormatted,
          r.workingHoursFormatted,
          r.lateMinutes,
          r.checkInStatus,
          r.earlyCheckoutMinutes,
          r.overtimeMinutes,
          r.warningLetterStatus,
          r.remarks || '',
          r.notes || '',
        ]),
      );
    }

    return Buffer.from('\uFEFF' + lines.join('\n'), 'utf-8');
  }

  async queueExport(
    opts: QueueEmployeeJourneyExportOptions,
  ): Promise<{ jobId: string }> {
    if (!this.exportQueue || !this.prisma) {
      throw new Error('Export queue is not initialized');
    }

    const jobId = uuidv4();
    const store = PrismaService.asyncLocalStorage.getStore();
    const tenantId = store?.tenantId || this.prisma.getTenantId() || '';
    const companyId = store?.companyId || tenantId;
    const tenantDbUrl = store?.dbUrl || this.prisma.getTenantDbUrl() || '';
    const ext = opts.format === 'csv' ? 'csv' : 'pdf';
    const fileName = `employee-journey-report-${new Date().toISOString().slice(0, 10)}.${ext}`;

    await this.prisma.exportHistory.create({
      data: {
        id: jobId,
        userId: opts.userId,
        fileName,
        filePath: path.join('uploads', 'exports', `export-${jobId}.${ext}`),
        moduleName: 'EMPLOYEE_JOURNEY_REPORT',
        status: 'PENDING',
      },
    });

    await this.exportQueue.add(
      {
        jobId,
        userId: opts.userId,
        tenantId,
        companyId,
        tenantDbUrl,
        employeeId: opts.employeeId,
        departmentId: opts.departmentId,
        subDepartmentId: opts.subDepartmentId,
        allEmployees: opts.allEmployees,
        dateFrom: opts.dateFrom,
        dateTo: opts.dateTo,
        yearMonth: opts.yearMonth,
        status: opts.status,
        format: ext,
      },
      {
        jobId,
        attempts: 1,
        removeOnComplete: false,
        removeOnFail: false,
        timeout: 2 * 60 * 60 * 1000,
      },
    );

    this.logger.log(
      `[AttendanceJourneyExport] Queued job ${jobId} for user ${opts.userId} (format: ${ext})`,
    );
    return { jobId };
  }

  async getJobStatus(
    jobId: string,
  ): Promise<{ state: string; progress: number }> {
    if (!this.exportQueue) {
      throw new NotFoundException(`Export queue unavailable`);
    }
    const job = await this.exportQueue.getJob(jobId);
    if (!job) {
      throw new NotFoundException(`Export job ${jobId} not found`);
    }
    const state = await job.getState();
    const progress =
      typeof job.progress() === 'number' ? (job.progress() as number) : 0;
    return { state, progress };
  }

  async streamExportFile(jobId: string, res: any): Promise<void> {
    if (!this.prisma) {
      throw new NotFoundException(`Export record ${jobId} not found`);
    }
    const record = await this.prisma.exportHistory.findUnique({
      where: { id: jobId },
      select: { fileName: true, filePath: true },
    });

    if (!record) {
      throw new NotFoundException(`Export record ${jobId} not found`);
    }

    try {
      await this.prisma.exportHistory.update({
        where: { id: jobId },
        data: { downloadCount: { increment: 1 } },
      });
    } catch (err: any) {
      this.logger.warn(
        `Could not update export download count for job ${jobId}: ${err.message}`,
      );
    }

    if (record.filePath.startsWith('s3://') && this.uploadService) {
      const s3Key = record.filePath.replace('s3://', '');
      const signedUrl = await this.uploadService.getSignedUrlForDownload(s3Key);
      return res.redirect(signedUrl, 302);
    }

    if (
      record.filePath.startsWith('http://') ||
      record.filePath.startsWith('https://')
    ) {
      return res.redirect(record.filePath, 302);
    }

    const filePath = path.join(process.cwd(), record.filePath);
    if (!fs.existsSync(filePath)) {
      throw new NotFoundException('Export file not found.');
    }

    const stat = fs.statSync(filePath);
    const stream = fs.createReadStream(filePath);
    const isPdf = record.fileName.endsWith('.pdf');

    res.header(
      'Content-Type',
      isPdf ? 'application/pdf' : 'text/csv; charset=utf-8',
    );
    res.header(
      'Content-Disposition',
      `attachment; filename="${record.fileName}"`,
    );
    res.header('Content-Length', stat.size);
    res.header('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(stream);
  }
}

