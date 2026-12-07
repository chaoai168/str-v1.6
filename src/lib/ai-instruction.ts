/**
 * Extracts a host AI instruction from the Inbox compose box when clicking "AI Draft".
 *
 * Rules:
 * 1. If the dropdown is set to `AI_Instr`, always treat compose text as the instruction.
 * 2. If compose text starts with `/`, always treat the text after `/` as the instruction.
 * 3. If the dropdown is in default `Message` mode (`""`) and compose text is non-empty
 *    and does NOT look like an already-framed guest message (greeting + team sign-off),
 *    automatically treat it as the host instruction so typed notes are never silently dropped.
 * 4. If an `AI_Draft`, `Saved`, or `M_Temp` template is selected (without a leading `/`),
 *    do not treat the existing draft/template body as an instruction.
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

  if (selectedTemplate === '') {
    const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
    const first = lines[0] || '';
    const last = lines[lines.length - 1] || '';
    const looksFramed =
      (/^(dear\s+|hi\s+|hello\s+|親愛的|亲爱的)/i.test(first) || /様$/.test(first)) &&
      (/(team|チーム|團隊|团队)$/i.test(last) || /よろしくお願/i.test(last));
    if (!looksFramed) {
      return raw;
    }
  }

  return undefined;
}
