import { expect, test } from '../../fixtures/cdp.fixture';
import {
  clearTokenGloss,
  ensureE2eProjectActive,
  ensureInterlinearizerOpenOnWeb,
  getInterlinearizerFrame,
  navigateToScriptureRef,
  waitForAppAndInterlinearizerReady,
} from '../../fixtures/helpers';

test.describe('Gloss round-trip', () => {
  test('typing a gloss on a token renders it in the gloss field', async ({ mainPage }) => {
    // This test front-loads the full open-project-and-navigate sequence and has been observed at
    // ~108s of the tier's 120s budget on CI, leaving no room for a slower runner. test.slow()
    // triples the timeout rather than raising it tier-wide, so the faster tests keep a tight bound.
    test.slow();
    // Shared-CDP readiness profile: lenient gate + short fail-fast budget — see the `cdp` option.
    await waitForAppAndInterlinearizerReady(mainPage, { cdp: true });
    await ensureInterlinearizerOpenOnWeb(mainPage);
    await ensureE2eProjectActive(mainPage);
    await navigateToScriptureRef(mainPage, 'GEN 1:1');
    await clearTokenGloss(mainPage, 'beginning');

    const frame = getInterlinearizerFrame(mainPage);

    // WEB Genesis 1:1 opens with "In the beginning".
    const glossInput = frame.getByLabel('Gloss for beginning', { exact: true }).first();
    await expect(glossInput).toBeVisible({ timeout: 30_000 });

    // Unique per run so a leftover value from a previous run can never false-pass.
    const gloss = `e2e-gloss-${Date.now()}`;
    await glossInput.click();
    await glossInput.fill(gloss);
    await glossInput.press('Tab');

    await expect(glossInput).toHaveValue(gloss);

    // No UI shows when the gloss write lands. A clear sent before the write lands writes nothing.
    // The write's reply then puts the gloss back.
    await mainPage.waitForTimeout(1_000);
    await clearTokenGloss(mainPage, 'beginning');
  });
});
