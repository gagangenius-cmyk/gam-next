import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('@/lib/sequelize', () => ({ sequelize: { query: (...args: unknown[]) => query(...args) } }));
// These pull in the Sequelize models, which need a real connection; listPayslips doesn't use them.
vi.mock('@/services/module-notification-service', () => ({ ModuleNotificationService: {} }));
vi.mock('@/services/document-service', () => ({ DocumentService: {} }));
vi.mock('@/lib/mailer', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/auth', () => ({ hashPassword: vi.fn() }));

import { HRService } from '@/services/hr-service';

describe('HRService.listPayslips', () => {
  beforeEach(() => {
    query.mockReset().mockResolvedValue([]);
  });

  it('defaults to 20 payslips', async () => {
    await HRService.listPayslips();

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1].replacements.limit).toBe(20);
  });

  it('caps requests at 20 while honoring smaller limits', async () => {
    await HRService.listPayslips({ limit: 100 });
    expect(query.mock.calls[0][1].replacements.limit).toBe(20);

    query.mockReset().mockResolvedValue([]);
    await HRService.listPayslips({ limit: 5 });
    expect(query.mock.calls[0][1].replacements.limit).toBe(5);
  });
});
