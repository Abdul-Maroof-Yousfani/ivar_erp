import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as XLSX from 'xlsx';
import { CsvParserService, ParsedRecord } from '../../common/services/csv-parser.service';
import { EmployeeValidatorService } from '../../common/services/employee-validator.service';
import { EmployeeUploadProcessor } from './employee-upload.processor';

describe('Employee Bulk Upload (Export CSV re-import & partial update)', () => {
  let tmpDir: string;
  let csvParser: CsvParserService;
  let validator: EmployeeValidatorService;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emp-upload-test-'));
    csvParser = new CsvParserService();
    validator = new EmployeeValidatorService();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const sampleExportCsv = [
    'IDENTITY,,,,,,,EMPLOYMENT,,,,,,,,,,,,,,,,PERSONAL,,,,,,,,,,CONTACT,,,,,FINANCIAL,,,,,,,AUDIT,',
    'Employee ID,Employee Name,Father/Husband,CNIC,CNIC Expiry,Lifetime CNIC,Status,Department,Sub-Department,Designation,Grade,Attendance ID,Joining Date,Probation Expiry,Employment Status,Reporting Manager,Location,Allocation,Working Hours Policy,Leaves Policy,Days Off,Remote Attendance,Overtime,Date of Birth,Gender,Nationality,Marital Status,Country,State/Province,City,Area,Current Address,Permanent Address,Contact Number,Emergency Contact,Emergency Person,Personal Email,Official Email,Salary,EOBI,EOBI Number,Provident Fund,Bank Name,Account Number,Account Title,Created At,Updated At',
    'IVAR-0133,Shehla,Sada Hussain,31203-1487096-6,,No,active,Retail,,Sales Associate,G6,IVAR-0133,2026-12-04,,Active,,DHA Z Block Lahore,Administration,D. Shop Shift 1 (12:00 PM – 9:00 PM) — 9 Hours,Annual Leaves,,No,No,,female,Pakistani,Single,Pakistan,Punjab,lahore,,HOUSE NO. E226,HOUSE NO. E226,0303-4510671,,,sh75851shahzad@gmail.com,sh75851shahzad@gmail.com,45000,No,,No,,,,2026-12-04 10:32:23,2026-12-04 11:43:32',
    'IVAR-0019,Muhammad Zeeshan,,N/A,,No,inactive,Packing,,Inventory checker,Grade A,IVAR-0019,2026-11-17,,Active,,Head Office (Karachi),,Day Shift (9-5),Executive Leave Policy,,No,No,1995-05-10,Male,Pakistani,,Pakistan,Sindh,Karachi,,HOUSE NO 20,,,,,zeeshanivar@gmail.com,zeeshanivar@gmail.com,36000,No,,No,,,,2026-11-17 09:22:43,2026-11-17 09:22:43',
    'Employee Export Summary,',
    'Export Date,"04/12/2026, 11:44:31 am"',
    'Total Employees,2',
    'Search Filter,(none)',
    'Department Filter,(all)',
    'Designation Filter,(all)',
    'Status Filter,(all)',
  ].join('\n');

  it('skips row 1 group headers and trailing Employee Export Summary rows in CSV export', async () => {
    const filePath = path.join(tmpDir, 'export.csv');
    fs.writeFileSync(filePath, sampleExportCsv, 'utf-8');

    const records: ParsedRecord[] = [];
    await csvParser.parseCSVFromPath(filePath, async (rec) => {
      records.push(rec);
    });

    expect(records).toHaveLength(2);
    expect(records[0].data['Employee ID']).toBe('IVAR-0133');
    expect(records[0].data['Location']).toBe('DHA Z Block Lahore');
    expect(records[0].data['Father/Husband']).toBe('Sada Hussain');
    expect(records[0].data['Joining Date']).toBe('2026-12-04');
    expect(records[0].data['State/Province']).toBe('Punjab');
    expect(records[1].data['Employee ID']).toBe('IVAR-0019');
    expect(records[1].data['Status']).toBe('inactive');

    const validationErrors = validator.validateRecords(records);
    expect(validationErrors).toEqual([]);
  });

  it('flags missing Employee ID during validation', () => {
    const validationErrors = validator.validateRecords([
      { row: 2, data: { 'Employee Name': 'No ID User', Location: 'Lahore' } },
    ]);
    expect(validationErrors).toHaveLength(1);
    expect(validationErrors[0].field).toBe('EmployeeID');
  });

  it('updates existing employee from exported CSV without wiping qualifications or overwriting dates/state', async () => {
    const filePath = path.join(tmpDir, 'export.csv');
    fs.writeFileSync(filePath, sampleExportCsv, 'utf-8');

    const records: ParsedRecord[] = [];
    await csvParser.parseCSVFromPath(filePath, async (rec) => {
      records.push(rec);
    });

    const qualificationDeleteMock = jest.fn();
    const employeeUpdateMock = jest.fn().mockResolvedValue({});
    const transferCreateMock = jest.fn().mockResolvedValue({});

    const existingEmployee = {
      id: 'emp-uuid-133',
      employeeId: 'IVAR-0133',
      locationId: 'old-loc-id',
      departmentId: 'dept-retail',
      countryId: 'country-pk',
      stateId: 'state-punjab',
      cityId: 'city-lahore',
    };

    const mockPrisma: any = {
      employee: {
        findUnique: jest.fn().mockResolvedValue(existingEmployee),
        update: employeeUpdateMock,
      },
      employeeQualification: {
        deleteMany: qualificationDeleteMock,
      },
      employeeTransferHistory: {
        create: transferCreateMock,
      },
      $transaction: async (cb: any) => cb(mockPrisma),
    };

    const mockMasterData: any = {
      getOrCreateDepartment: jest.fn().mockResolvedValue('dept-retail'),
      getOrCreateSubDepartment: jest.fn().mockResolvedValue(null),
      getOrCreateDesignation: jest.fn().mockResolvedValue('desig-sales'),
      getOrCreateEmployeeGrade: jest.fn().mockResolvedValue('grade-g6'),
      getOrCreateMaritalStatus: jest.fn().mockResolvedValue('marital-single'),
      getOrCreateEmploymentStatus: jest.fn().mockResolvedValue('empstatus-active'),
      getOrCreateLocation: jest.fn(),
      findLocationByName: jest.fn().mockResolvedValue('new-loc-dha-z'),
      getOrCreateWorkingHoursPolicy: jest.fn().mockResolvedValue('wh-policy-1'),
      getOrCreateLeavesPolicy: jest.fn().mockResolvedValue('leaves-annual'),
      getOrCreateAllocation: jest.fn().mockResolvedValue('alloc-admin'),
      getOrCreateQualification: jest.fn().mockResolvedValue(null),
      getOrCreateInstitute: jest.fn().mockResolvedValue(null),
      findCountryByName: jest.fn().mockResolvedValue('country-pk'),
      getOrCreateState: jest.fn().mockResolvedValue('state-punjab'),
      getOrCreateCity: jest.fn().mockResolvedValue('city-lahore'),
    };

    const processor = new EmployeeUploadProcessor(
      csvParser,
      validator,
      { emit: jest.fn() } as any,
      { create: jest.fn() } as any,
    );

    const progress = {
      totalRecords: 1,
      processedRecords: 0,
      successRecords: 0,
      failedRecords: 0,
      skippedRecords: 0,
      errors: [],
    };
    const importErrors: any[] = [];

    await (processor as any).processBatch(
      [records[0]],
      progress,
      'upload-1',
      mockPrisma,
      mockMasterData,
      importErrors,
      'user-admin-1',
    );

    expect(importErrors).toEqual([]);
    expect(progress.successRecords).toBe(1);
    expect(qualificationDeleteMock).not.toHaveBeenCalled();

    const updateArgs = employeeUpdateMock.mock.calls[0][0].data;
    expect(updateArgs.fatherHusbandName).toBe('Sada Hussain');
    expect(updateArgs.joiningDate).toEqual(new Date('2026-12-04'));
    expect(updateArgs.location).toEqual({ connect: { id: 'new-loc-dha-z' } });
    expect(updateArgs.state).toEqual({ connect: { id: 'state-punjab' } });
    expect(updateArgs.status).toBe('active');
    expect(mockMasterData.getOrCreateState).toHaveBeenCalledWith('Punjab', 'country-pk');

    expect(transferCreateMock).toHaveBeenCalledTimes(1);
    expect(transferCreateMock.mock.calls[0][0].data).toMatchObject({
      employeeId: 'emp-uuid-133',
      previousLocationId: 'old-loc-id',
      newLocationId: 'new-loc-dha-z',
      reason: 'Bulk upload location update',
      createdById: 'user-admin-1',
    });
  });

  it('supports minimal 2-column CSV (Employee ID, Location) without touching other fields', async () => {
    const filePath = path.join(tmpDir, 'minimal-location.csv');
    fs.writeFileSync(filePath, 'Employee ID,Location\nIVAR-0001,Head Office (Karachi)\n', 'utf-8');

    const records: ParsedRecord[] = [];
    await csvParser.parseCSVFromPath(filePath, async (rec) => {
      records.push(rec);
    });

    expect(records).toHaveLength(1);
    expect(validator.validateRecords(records)).toEqual([]);

    const employeeUpdateMock = jest.fn().mockResolvedValue({});
    const transferCreateMock = jest.fn().mockResolvedValue({});
    const mockPrisma: any = {
      employee: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'emp-uuid-0001',
          employeeId: 'IVAR-0001',
          locationId: null,
          departmentId: 'dept-acc',
          countryId: 'country-pk',
          stateId: 'state-sindh',
          cityId: 'city-karachi',
        }),
        update: employeeUpdateMock,
      },
      employeeQualification: { deleteMany: jest.fn() },
      employeeTransferHistory: { create: transferCreateMock },
      $transaction: async (cb: any) => cb(mockPrisma),
    };

    const mockMasterData: any = {
      getOrCreateLocation: jest.fn(),
      findLocationByName: jest.fn().mockResolvedValue('loc-ho-khi'),
    };

    const processor = new EmployeeUploadProcessor(
      csvParser,
      validator,
      { emit: jest.fn() } as any,
      { create: jest.fn() } as any,
    );

    const progress = {
      totalRecords: 1,
      processedRecords: 0,
      successRecords: 0,
      failedRecords: 0,
      skippedRecords: 0,
      errors: [],
    };

    await (processor as any).processBatch(
      records,
      progress,
      'upload-2',
      mockPrisma,
      mockMasterData,
      [],
      'user-admin-1',
    );

    expect(progress.successRecords).toBe(1);
    expect(employeeUpdateMock).toHaveBeenCalledWith({
      where: { id: 'emp-uuid-0001' },
      data: { location: { connect: { id: 'loc-ho-khi' } } },
    });
    expect(transferCreateMock).toHaveBeenCalledTimes(1);
    expect(mockMasterData.getOrCreateLocation).not.toHaveBeenCalled();
  });

  it('rejects unknown locations in validation and import without creating a new location', async () => {
    const filePath = path.join(tmpDir, 'unknown-location.csv');
    fs.writeFileSync(filePath, 'Employee ID,Location\nIVAR-0001,NonExistent Branch\n', 'utf-8');

    const records: ParsedRecord[] = [];
    await csvParser.parseCSVFromPath(filePath, async (rec) => {
      records.push(rec);
    });

    const mockMasterData: any = {
      findLocationByName: jest.fn().mockResolvedValue(null),
      getOrCreateLocation: jest.fn(),
    };

    const employeeUpdateMock = jest.fn();
    const mockPrisma: any = {
      employee: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'emp-uuid-0001',
          employeeId: 'IVAR-0001',
          locationId: null,
          departmentId: 'dept-acc',
          countryId: 'country-pk',
          stateId: 'state-sindh',
          cityId: 'city-karachi',
        }),
        update: employeeUpdateMock,
      },
      employeeQualification: { deleteMany: jest.fn() },
      employeeTransferHistory: { create: jest.fn() },
      $transaction: async (cb: any) => cb(mockPrisma),
    };

    const processor = new EmployeeUploadProcessor(
      csvParser,
      validator,
      { emit: jest.fn() } as any,
      { create: jest.fn() } as any,
    );

    const locErrors = await (processor as any).checkLocationExistence(records, mockMasterData);
    expect(locErrors).toHaveLength(1);
    expect(locErrors[0]).toMatchObject({
      field: 'Location',
      value: 'NonExistent Branch',
      reason: "Location 'NonExistent Branch' does not exist in master data.",
    });

    const progress = {
      totalRecords: 1,
      processedRecords: 0,
      successRecords: 0,
      failedRecords: 0,
      skippedRecords: 0,
      errors: [],
    };
    const importErrors: any[] = [];

    await (processor as any).processBatch(
      records,
      progress,
      'upload-3',
      mockPrisma,
      mockMasterData,
      importErrors,
      'user-admin-1',
    );

    expect(progress.failedRecords).toBe(1);
    expect(progress.successRecords).toBe(0);
    expect(importErrors[0].reason).toBe("Location 'NonExistent Branch' does not exist in master data.");
    expect(mockMasterData.getOrCreateLocation).not.toHaveBeenCalled();
    expect(employeeUpdateMock).not.toHaveBeenCalled();
  });

  it('preserves exact calendar dates from Excel serial dates and DD-MMM-YYYY strings in UTC', async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['IDENTITY', '', '', ''],
      ['Employee ID', 'Employee Name', 'Date of Birth', 'Joining Date'],
      ['IVAR-0001', 'Muhammad Saad', new Date(Date.UTC(2001, 8, 20)), '01-Dec-2026'],
    ]);
    // Ensure Date of Birth cell is written as an Excel date cell (serial 37154 = 2001-09-20)
    ws['C3'] = { t: 'n', v: 37154, z: 'dd-mmm-yyyy' };
    XLSX.utils.book_append_sheet(wb, ws, 'Employees');
    const xlsxPath = path.join(tmpDir, 'dates.xlsx');
    XLSX.writeFile(wb, xlsxPath);

    const records: ParsedRecord[] = [];
    await csvParser.parseExcelFromPath(xlsxPath, async (rec) => {
      records.push(rec);
    });

    expect(records).toHaveLength(1);

    const processor = new EmployeeUploadProcessor(
      csvParser,
      validator,
      { emit: jest.fn() } as any,
      { create: jest.fn() } as any,
    );

    const dob = (processor as any).parseDateValue(records[0].data['Date of Birth']);
    const joining = (processor as any).parseDateValue(records[0].data['Joining Date']);

    expect(dob.toISOString()).toBe('2001-09-20T00:00:00.000Z');
    expect(joining.toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
});
