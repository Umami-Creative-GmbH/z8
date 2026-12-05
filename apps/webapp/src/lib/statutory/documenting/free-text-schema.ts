/**
 * The free text of every free-text documenting command (#2219), for the actions' input schemas and
 * the forms' limits. A blank reason passes here: the documenting command refuses it with
 * `statutory_reason_required`, so every form shows its own message for it.
 */
import { z } from "zod";

/** The most characters a reason or a legal note may have, after trimming. */
export const STATUTORY_FREE_TEXT_MAX_LENGTH = 2000;

/** Why the finding is acknowledged, trimmed. */
export const statutoryReasonSchema = z.string().trim().max(STATUTORY_FREE_TEXT_MAX_LENGTH);

/** The optional legal note, trimmed; an action adds `.nullable()`/`.optional()` as its form sends. */
export const statutoryLegalNoteSchema = z.string().trim().max(STATUTORY_FREE_TEXT_MAX_LENGTH);
