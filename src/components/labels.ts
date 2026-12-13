import type { Horizon, LifeDomain } from '../engine/index.ts';

export const DOMAIN_LABELS: Record<LifeDomain, string> = {
  work_career: 'Work & Career',
  learning_skills: 'Learning & Skills',
  fun_projects: 'Fun & Tech Projects',
  health_fitness: 'Health & Fitness',
  social_relationships: 'Social & Relationships',
  admin_maintenance: 'Admin & Life Maintenance',
};

export const HORIZON_LABELS: Record<Horizon, string> = {
  life: 'Life Goal',
  six_month: '6-Month Horizon',
  quarterly: 'Quarterly (3-Month)',
  cycle: '3-Week Cycle / Initiative',
  task: 'Atomic Task',
};

/** Returns a dynamic default quarter label (`YYYY-Q#`) and UTC start date (`YYYY-MM-DD`). */
export function getDefaultQuarterPlan(now = new Date()): {
  quarterLabel: string;
  startDate: string;
} {
  const safeDate = Number.isNaN(now.getTime()) ? new Date() : now;
  const year = safeDate.getUTCFullYear();
  const quarter = Math.floor(safeDate.getUTCMonth() / 3) + 1;
  return {
    quarterLabel: `${year}-Q${quarter}`,
    startDate: safeDate.toISOString().slice(0, 10),
  };
}
