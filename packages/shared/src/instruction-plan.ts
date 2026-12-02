import { z } from 'zod';

export const INSTRUCTION_TEXT_MAX = 64_000;
export const INSTRUCTION_PDF_MAX_BYTES = 25 * 1024 * 1024;
export const INSTRUCTION_REQUIREMENTS_MAX = 48;
export const INSTRUCTION_PDF_MAX_PAGES = 100;

export const InstructionTextBody = z.strictObject({
  text: z.string().trim().min(1).max(INSTRUCTION_TEXT_MAX),
});

const itemName = z.string().trim().min(1).max(200);
const excerpt = z.string().trim().min(5).max(240);
const note = z.string().trim().min(1).max(200);

export const InstructionAlternative = z.strictObject({
  name: itemName,
  quantity: z.number().int().positive().max(999_999_999).nullable(),
  reason: note,
  evidence: excerpt.nullable(),
});

export const InstructionRequirement = z.strictObject({
  name: itemName,
  partNumber: z.string().trim().min(1).max(120).nullable(),
  category: z.enum(['material', 'tool', 'consumable', 'safety']),
  quantity: z.number().int().positive().max(999_999_999).nullable(),
  measure: z.string().trim().min(1).max(80).nullable(),
  optional: z.boolean(),
  critical: z.boolean(),
  evidence: excerpt,
  alternatives: z.array(InstructionAlternative).max(3),
});

export const InstructionExtraction = z.strictObject({
  requirements: z.array(InstructionRequirement).max(INSTRUCTION_REQUIREMENTS_MAX),
});

export const InstructionPlanResult = z.strictObject({
  requirements: z
    .array(
      InstructionRequirement.extend({
        page: z.number().int().positive().nullable(),
        alternatives: z
          .array(
            InstructionAlternative.extend({
              page: z.number().int().positive().nullable(),
            }),
          )
          .max(3),
      }),
    )
    .max(INSTRUCTION_REQUIREMENTS_MAX),
  truncated: z.boolean(),
  omitted: z.number().int().nonnegative(),
});

export type InstructionPlan = z.output<typeof InstructionPlanResult>;
export type InstructionPlanItem = InstructionPlan['requirements'][number];
