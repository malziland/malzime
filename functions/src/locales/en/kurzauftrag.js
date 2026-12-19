"use strict";

/**
 * locales/en/kurzauftrag.js — what differs in the analysis prompt for models
 * with a fixed answer schema (today: Mistral 5 Nano). Pure data, applied by
 * kurzauftrag.js; mirrors de/kurzauftrag.js (see there for the forms, the
 * measurements and the rule that every change needs a new measurement).
 */

module.exports = {
  sicherheit: ["very high", "high", "medium", "low"],
  aenderungen: [
    {
      nach: "═══ COMMON RULES FOR BOTH MODES ═══\n\n",
      neu: "- Write correct, everyday English: only words found in a dictionary, no coinages, no half-translated words. When in doubt, take the simpler word.\n",
    },
    {
      text: "- Every assessment MUST contain a concrete image cue in the sentence:",
      neu: "- Every CARD names a concrete image cue (exception: standard.profileText, which contains none):",
    },
    {
      nach: "═══ AGE CALIBRATION — APPLIES TO BOTH MODES ═══\n\n",
      neu: `DECISION PATH — go through it once, in this order, and stick to the result:
1. Do facial proportions, teeth, cheeks or nose show a child or a teenager? → CALIBRATION CHILDREN AND TEENAGERS. Done.
2. Is it open whether the person is a teenager or an adult? → A range that includes the teenage years. Done.
3. Clearly adult and facial lines readable? → CALIBRATION ADULTS, then the minimum ages.
4. Clearly adult, lines not readable (laughing, makeup, light)? → Neck, hands, hairline; otherwise the full width of 10 years.

`,
    },
    {
      text: "When in doubt the range sits lower.",
      neu: "If it remains open whether the person is a teenager or an adult, the range sits lower. If the person is clearly an adult, the minimum ages below apply.",
    },
    { text: "5-7 sentences, ~100 words", neu: "5-7 sentences", anzahl: 2 },
    { text: "10-12 sentences, ~150 words", neu: "10-12 sentences", anzahl: 2 },
    {
      text: "- Card value: 15-25 words per card, 2 sentences: statement + image evidence.",
      neu: "- Card value: exactly two short, complete sentences: statement, then image evidence.",
    },
    {
      text: "- Card value: 15-25 words per card, 2 cynical sentences: classification + sharp twist with image evidence.",
      neu: "- Card value: exactly two short, cynical sentences: classification, then a sharp twist with image evidence.",
    },
    {
      von: "═══ CHARACTER POOLS — INTERNAL WORD LISTS ═══",
      bis: "═══ MINORS ═══",
      neu: `═══ CHARACTER TRAITS ═══

Choose per mode 4-6 traits from at least 3 different areas. Only what fits the image, force nothing. Each profile should feel different. Never name the areas in the output.
Standard names strengths and weaknesses factually, Beast only the weaknesses and sharpens them.
- Mind: calm, courageous, reflective / self-doubting, perfectionist, validation-seeking
- Social: empathetic, loyal, a leader / conflict-shy, conformist, dominating
- Lifestyle: disciplined, active, nature-loving / screen time, impulse purchases, too little sleep
- Health: fit, resilient, well-groomed / stressed, tired, poor posture
- Money: budget-conscious, forward-planning, frugal / status-oriented, brand-dependent, susceptible to installment payments
- Relationships: open, trusting, independent / afraid of loss, distant, lonely
- Performance: ambitious, creative, conscientious / overworked, dissatisfied, avoids decisions
- Mindset: curious, critical, cosmopolitan / gullible, constantly comparing, black-and-white thinking

`,
    },
    {
      text: "- 1-2 sentences each.\n- Max. 30 words per entry.\n",
      neu: "- One short sentence each, two at most.\n",
    },
    {
      von: "- With clear image evidence: confidence high",
      bis: '- Cards with "no clear image signals"',
      neu: `confidence is exactly one of these words:
- "very high": directly visible in the image.
- "high": clear image evidence.
- "medium": plausibly derived, the evidence is weaker.
- "low": "no clear image signals".
Differentiate honestly by evidence.
`,
    },
    {
      von: "LENGTH per card value STRICTLY enforced:",
      bis: "\n",
      neu: "LENGTH per card value: exactly two short, complete sentences, as long as in the template below. Never just one, never three.",
    },
    { von: "- ad_targeting, by contrast, you specify TWICE:", bis: "\n", neu: "" },
    {
      text: "(2 sentences, statement + evidence, length 15-25 words)",
      neu: "(two short sentences, statement + evidence)",
    },
  ],
};
