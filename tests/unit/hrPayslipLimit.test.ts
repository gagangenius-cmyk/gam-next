import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('@/lib/sequelize', () => ({ sequelize: { query: (...args: unknown[]) => query(...args) } }));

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
