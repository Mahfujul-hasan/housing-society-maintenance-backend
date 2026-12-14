import { createRouter, registerCrud } from '../core/crud.js'
import { summary } from '../core/present.js'
import { PRIORITIES } from '../domain/complaint-machine.js'

export const categoryDef = {
  name: 'complaint-categories',
  entity: 'complaint_category',
  label: 'Category',
  permissions: { read: '*', create: 'settings.manage', update: 'settings.manage', delete: 'settings.manage' },
  filters: ['isActive', 'defaultPriority', 'departmentId'],
  search: ['code', 'name', 'nameBn'],
  defaultSort: 'sortOrder',
  unique: ['code'],
  softDelete: true,
  audit: true,
  schema: {
    code: { type: 'string', required: true, max: 40 },
    name: { type: 'string', required: true, max: 100 },
    nameBn: { type: 'string', max: 100 },
    description: 'text',
    examples: { type: 'string', max: 300 },
    defaultPriority: { type: 'enum', values: PRIORITIES, default: 'medium' },
    departmentId: { type: 'id', ref: 'departments' },
    skillId: { type: 'id', ref: 'skills' },
    icon: { type: 'string', max: 40 },
    sortOrder: { type: 'integer', min: 0, default: 0 },
    isActive: { type: 'boolean', default: true },
  },
  present: (category) => ({
    ...category,
    department: summary('departments', category.departmentId),
    skill: summary('skills', category.skillId),
  }),
}

/** One rule per priority; rows are seeded and only edited, never created or deleted. */
export const slaRuleDef = {
  name: 'sla-rules',
  entity: 'sla_rule',
  label: 'SLA rule',
  permissions: { read: '*', update: 'settings.manage' },
  defaultSort: 'sortOrder',
  audit: true,
  schema: {
    responseMinutes: { type: 'integer', min: 1, max: 10_080 },
    resolutionMinutes: { type: 'integer', min: 1, max: 43_200 },
    businessHoursOnly: 'boolean',
    description: { type: 'string', max: 300 },
  },
}

export const categoriesRouter = registerCrud(createRouter(), categoryDef)
export const slaRulesRouter = registerCrud(createRouter(), slaRuleDef)
