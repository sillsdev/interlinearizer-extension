import { expect, test } from '../../fixtures/cdp.fixture';
import {
  clearTokenGloss,
  closeInterlinearizerTab,
  ensureE2eProjectActive,
  ensureInterlinearizerOpenOnWeb,
  getInterlinearizerFrame,
  navigateToScriptureRef,
  waitForAppAndInterlinearizerReady,
} from '../../fixtures/helpers';

test.describe('Analysis persistence', () => {
  test('a gloss survives closing and reopening the interlinearizer', async ({ mainPage }) => {
    // Two full open cycles (plus first-use project creation and book loading) exceed the 120 s
    // default. test.slow() triples the overall test timeout, not the readiness wait below.
    test.slow();
    // Shared-CDP readiness profile: lenient gate + short fail-fast budget — see the `cdp` option.
    await waitForAppAndInterlinearizerReady(mainPage, { cdp: true });
    await ensureInterlinearizerOpenOnWeb(mainPage);
    await ensureE2eProjectActive(mainPage);
    await navigateToScriptureRef(mainPage, 'GEN 1:1');
    await clearTokenGloss(mainPage, 'beginning');

    const frame = getInterlinearizerFrame(mainPage);
    const glossInput = frame.getByLabel('Gloss for beginning', { exact: true }).first();

    // Unique per run so a leftover value from a previous run can never false-pass.
    const gloss = `e2e-persist-${Date.now()}`;
    await glossInput.click();
    await glossInput.fill(gloss);
    await glossInput.press('Tab');
    await expect(glossInput).toHaveValue(gloss);

    // The gloss command writes to the C# store, with no UI signal that the write has landed. This
    // fixed wait gives the write time to land before the tab closes.
    await mainPage.waitForTimeout(1_000);

    await closeInterlinearizerTab(mainPage);

    await ensureInterlinearizerOpenOnWeb(mainPage);
    await navigateToScriptureRef(mainPage, 'GEN 1:1');

    const reopenedFrame = getInterlinearizerFrame(mainPage);
    const reopenedGlossInput = reopenedFrame
      .getByLabel('Gloss for beginning', { exact: true })
      .first();
    await expect(reopenedGlossInput).toBeVisible({ timeout: 30_000 });
    await expect(reopenedGlossInput).toHaveValue(gloss);

    await clearTokenGloss(mainPage, 'beginning');
  });
});
