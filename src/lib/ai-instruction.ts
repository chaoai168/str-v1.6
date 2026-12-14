/**
 * Extracts a host AI instruction from the Inbox compose box when clicking "AI Draft".
 *
 * Rules:
 * 1. If the dropdown is set to `AI_Instr`, always treat compose text as the instruction.
 * 2. If compose text starts with `/`, always treat the text after `/` as the instruction.
 * 3. For ANY other dropdown value (`""`, `AI_Draft`, `Saved`, or any stage template):
 *    if the compose text does NOT look like an already-framed guest reply (greeting + team sign-off,
 *    or an existing "Dear <Name>," draft body), ALWAYS treat it as the host instruction so typed
 *    instructions are never silently dropped when the user forgets to reset the dropdown.
 */
export function extractAiInstructionFromCompose(
  composeBody: string,
  selectedTemplate: string
): string | undefined {
  const raw = composeBody.trim();
  if (!raw) return undefined;

  if (selectedTemplate === 'AI_Instr') {
    const cleaned = raw.replace(/^\/+/, '').trim();
    return cleaned || undefined;
  }

  if (raw.startsWith('/')) {
    const cleaned = raw.replace(/^\/+/, '').trim();
    return cleaned || undefined;
  }

  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const first = lines[0] || '';
  const last = lines[lines.length - 1] || '';

  const startsWithGuestGreeting =
    /^(dear\s+|hi\s+|hello\s+|親愛的|亲爱的)/i.test(first) || /様$/.test(first);
  const endsWithTeamSignoff =
    /(team|チーム|團隊|团队)$/i.test(last) || /よろしくお願/i.test(last);

  // Full framed message (greeting + team sign-off) -> already a finished reply, not an instruction
  if (startsWithGuestGreeting && endsWithTeamSignoff) {
    return undefined;
  }

  // Existing draft/template still sitting in the box untouched (starts with "Dear ...,")
  if (selectedTemplate !== '' && /^(dear\s+|親愛的|亲爱的)/i.test(first)) {
    return undefined;
  }

  // Otherwise, ALWAYS treat whatever the user typed in the message box as the host instruction
  return raw;
}
