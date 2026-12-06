// Standard BOP wizard click helpers (moved from Create_BOP.test.js so WB Express converted submissions reuse them)
function bopSteps(page) {
  // ── Modal dismissal with retry loop ──────────────────────────────────────────
  async function dismissStatusModal() {
    try {
      for (let i = 0; i < 5; i++) {
        const modal = page.locator('#dgic-status-message');
        const isVisible = await modal.isVisible().catch(() => false);
        if (!isVisible) return;
        console.log('Status modal visible (attempt ' + (i + 1) + ') - dismissing...');
        const btn = modal.locator('button').first();
        if (await btn.count() > 0) await btn.click({ force: true }).catch(() => { });
        await modal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => { });
        await page.waitForTimeout(300);
      }
    } catch (e) { }
  }

  async function waitForModalsToClose(timeout = 8000) {
    await dismissStatusModal();
    try {
      const otherModals = [
        '.ui-widget-overlay',
        '#gw-click-overlay.gw-disable-click',
        '.gw-click-overlay',
      ];
      for (const selector of otherModals) {
        const modal = page.locator(selector).first();
        const count = await modal.count().catch(() => 0);
        if (count === 0) continue;
        const isVisible = await modal.isVisible().catch(() => false);
        if (isVisible) await modal.waitFor({ state: 'hidden', timeout }).catch(() => { });
      }
    } catch (e) { }
  }

  // Several silent, hard-to-diagnose failures traced back to a navigation
  // button (Save Building/Classification, Next, Continue) simply never
  // appearing - the bare TimeoutError gave no clue whether the page was
  // stuck on an earlier screen, showing an unhandled validation error, or
  // something else entirely. Dump what's actually on screen before failing
  // so the next occurrence is a fact, not a guess.
  async function dumpNavFailureDiagnostic(label) {
    const diag = await page.evaluate(() => ({
      url: location.href,
      heading: (document.querySelector('h1, h2, .gw-title, [role="heading"]')?.textContent || '').trim().slice(0, 200),
      visibleButtons: [...document.querySelectorAll('button')]
        .filter(el => el.offsetParent !== null)
        .map(el => (el.textContent || '').trim()).filter(Boolean).slice(0, 15),
      visibleErrors: [...document.querySelectorAll('[class*="error" i], [class*="alert" i], [class*="danger" i]')]
        .filter(el => el.offsetParent !== null)
        .map(el => (el.textContent || '').trim()).filter(Boolean).slice(0, 5),
    })).catch(() => ({}));
    console.log(label + ': button not visible after 30s - page diagnostic: ' + JSON.stringify(diag));
  }

  // ── Safe click helpers with retry loop ────────────────────────────────────────
  async function safeClick(locator, options = {}) {
    const locVisible = await locator.waitFor({ state: 'visible', timeout: 30000 }).then(() => true).catch(() => false);
    if (!locVisible) {
      await dumpNavFailureDiagnostic('safeClick');
      await locator.waitFor({ state: 'visible', timeout: 1000 });
    }
    await waitForModalsToClose();
    let clicked = false;
    for (let attempt = 1; attempt <= 4 && !clicked; attempt++) {
      try {
        await dismissStatusModal();
        await locator.click({ ...options, timeout: 10000 });
        clicked = true;
      } catch (e) {
        console.log('safeClick attempt ' + attempt + ': ' + e.message.split('\n')[0]);
        await dismissStatusModal();
        await page.waitForTimeout(500);
      }
    }
    if (!clicked) await locator.click({ ...options, force: true });
  }

  async function safeNextClick() {
    const btn = page.getByRole('button', { name: 'Next' });
    const nextVisible = await btn.waitFor({ state: 'visible', timeout: 30000 }).then(() => true).catch(() => false);
    if (!nextVisible) {
      await dumpNavFailureDiagnostic('safeNextClick');
      await btn.waitFor({ state: 'visible', timeout: 1000 });
    }
    await dismissStatusModal();
    const isDisabled = await btn.evaluate(el => el.disabled || el.classList.contains('disabled')).catch(() => false);
    if (isDisabled) {
      await page.waitForFunction(() => {
        const b = Array.from(document.querySelectorAll('button')).find(b =>
          b.textContent.trim().startsWith('Next') && b.classList.contains('btn-primary'));
        return b ? !b.disabled && !b.classList.contains('disabled') : true;
      }, { timeout: 15000 }).catch(() => { });
      await dismissStatusModal();
    }
    let clicked = false;
    for (let attempt = 1; attempt <= 4 && !clicked; attempt++) {
      try {
        await dismissStatusModal();
        await btn.click({ timeout: 10000 });
        clicked = true;
      } catch (e) {
        console.log('safeNextClick attempt ' + attempt + ': ' + e.message.split('\n')[0]);
        await dismissStatusModal();
        await page.waitForTimeout(500);
      }
    }
    if (!clicked) await btn.click({ force: true });
  }

  async function safeContinueClick() {
    let btn = page.getByRole('button', { name: 'Continue ' });
    let continueVisible = await btn.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false);
    if (!continueVisible) {
      // Confirmed live on CP: some screens in this wizard label their
      // "proceed" button "Next" instead of "Continue " (e.g. the Mortgagees
      // screen) - try that before giving up and dumping a diagnostic.
      const nextBtn = page.getByRole('button', { name: 'Next ' });
      const nextVisible = await nextBtn.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false);
      if (nextVisible) {
        console.log('safeContinueClick: "Continue " not found, using "Next " instead');
        btn = nextBtn;
        continueVisible = true;
      }
    }
    if (!continueVisible) {
      await dumpNavFailureDiagnostic('safeContinueClick');
      await btn.waitFor({ state: 'visible', timeout: 1000 });
    }
    await dismissStatusModal();
    let clicked = false;
    for (let attempt = 1; attempt <= 4 && !clicked; attempt++) {
      try {
        await dismissStatusModal();
        await btn.click({ timeout: 10000 });
        clicked = true;
      } catch (e) {
        console.log('safeContinueClick attempt ' + attempt + ': ' + e.message.split('\n')[0]);
        await dismissStatusModal();
        await page.waitForTimeout(500);
      }
    }
    if (!clicked) await btn.click({ force: true });
  }

  async function clickIfExists(buttonName) {
    try {
      await dismissStatusModal();
      const btn = page.getByRole('button', { name: buttonName });
      // Fast presence probe instead of relying on click()'s full 5s
      // actionability timeout to detect "not present".
      const visible = await btn.waitFor({ state: 'visible', timeout: 1500 }).then(() => true).catch(() => false);
      if (!visible) { console.log('"' + buttonName + '" not present, skipping'); return; }
      await btn.click({ timeout: 3000 });
      console.log('"' + buttonName + '" clicked');
    } catch (_) {
      console.log('"' + buttonName + '" not present, skipping');
    }
  }
  return { dismissStatusModal, waitForModalsToClose, safeClick, safeNextClick, safeContinueClick, clickIfExists };
}

module.exports = { bopSteps };
