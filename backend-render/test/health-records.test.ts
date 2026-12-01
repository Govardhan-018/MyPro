import { describe, it, expect, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EDIT_WINDOW_MS, HealthService, editWindow } from '../src/health/health-records.module';
import { fakeDb, type Row } from './fake-db';

/**
 * Health records (migration 0030): only the symptom and its start date are
 * required, medications are saved with the record, and a record can be
 * edited for 10 days after its last edit — then the API answers 403.
 */

const USER = { id: 'u1', token: 't' } as never;
const DAY = 24 * 60 * 60 * 1000;

function setup() {
  const tables: Record<string, Row[]> = { health_records: [], health_medications: [], health_symptoms: [] };
  const db = fakeDb(tables);
  const service = new HealthService({ forUser: () => db, admin: db } as never, { record: async () => {} } as never);
  return { tables, service };
}

describe('editWindow', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  it('is open for 10 days after the last edit, then locked', () => {
    expect(editWindow({ last_edited_at: new Date(now - 9 * DAY).toISOString() }, now).open).toBe(true);
    expect(editWindow({ last_edited_at: new Date(now - 10 * DAY).toISOString() }, now).open).toBe(true);
    expect(editWindow({ last_edited_at: new Date(now - 10 * DAY - 1).toISOString() }, now).open).toBe(false);
  });
  it('falls back to updated_at, then created_at', () => {
    const old = new Date(now - 30 * DAY).toISOString();
    expect(editWindow({ updated_at: old }, now).open).toBe(false);
    expect(editWindow({ created_at: new Date(now - DAY).toISOString() }, now).until).toBe(
      new Date(now - DAY + EDIT_WINDOW_MS).toISOString(),
    );
  });
});

describe('HealthService', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('needs only the symptom and start date', async () => {
    const rec = await ctx.service.create(USER, { name: 'Fever', started_on: '2026-12-01' });
    expect(rec).toMatchObject({ name: 'Fever', started_on: '2026-12-01', editable: true });
    await expect(ctx.service.create(USER, { started_on: '2026-12-01' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(ctx.service.create(USER, { name: 'Fever' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('saves the doctor branch and medications with the record', async () => {
    const rec = await ctx.service.create(USER, {
      name: 'Throat infection',
      started_on: '2026-11-20',
      severity: 'moderate',
      doctor_visited: true,
      doctor: 'City Clinic',
      hospital_location: 'MG Road',
      consultation_on: '2026-11-21',
      medications: [
        { name: 'Amoxicillin', form: 'pills', quantity: 21 },
        { name: 'Cough syrup', form: 'syrup' },
      ],
    });
    expect(rec.severity).toBe('moderate');
    expect(ctx.tables.health_medications.map((m) => [m.name, m.form, m.quantity])).toEqual([
      ['Amoxicillin', 'pills', 21],
      ['Cough syrup', 'syrup', null],
    ]);
  });

  it('rejects an end before the start, and an unknown severity', async () => {
    await expect(
      ctx.service.create(USER, { name: 'x', started_on: '2026-12-01', ended_on: '2026-11-30' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      ctx.service.create(USER, { name: 'x', started_on: '2026-12-01', severity: 'awful' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('an edit inside the window succeeds, replaces medications and restarts the window', async () => {
    const rec = await ctx.service.create(USER, {
      name: 'Fever',
      started_on: '2026-11-28',
      medications: [{ name: 'Paracetamol', form: 'pills', quantity: 10 }],
    });
    const row = ctx.tables.health_records[0];
    row.last_edited_at = new Date(Date.now() - 9 * DAY).toISOString();
    const updated = await ctx.service.update(USER, rec.id as string, {
      ended_on: '2026-12-01',
      recovery_days: 4,
      medications: [],
    });
    expect(updated).toMatchObject({ ended_on: '2026-12-01', recovery_days: 4, editable: true });
    expect(Date.now() - Date.parse(String(row.last_edited_at))).toBeLessThan(5_000);
    expect(ctx.tables.health_medications).toHaveLength(0);
  });

  it('refuses with 403 once 10 days have passed since the last edit', async () => {
    const rec = await ctx.service.create(USER, { name: 'Fever', started_on: '2026-11-01' });
    const row = ctx.tables.health_records[0];
    row.last_edited_at = new Date(Date.now() - 11 * DAY).toISOString();
    await expect(ctx.service.update(USER, rec.id as string, { notes: 'late' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(ctx.service.addSymptom(USER, rec.id as string, { name: 'Cough' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(row.notes).toBeUndefined();
    const listed = await ctx.service.list(USER);
    expect(listed[0]).toMatchObject({ editable: false });
  });

  it('a record cannot continue itself', async () => {
    const rec = await ctx.service.create(USER, { name: 'Fever', started_on: '2026-11-01' });
    await expect(
      ctx.service.update(USER, rec.id as string, { parent_record_id: rec.id }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
