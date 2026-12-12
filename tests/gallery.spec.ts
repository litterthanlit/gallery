import { expect, test, type Page } from "@playwright/test";

function selection(page: Page) {
  return page.getByRole("application").getByRole("button", { pressed: true });
}

test("hopping between works uses one history entry", async ({ page }) => {
  await page.goto("/art");
  await page.getByRole("button", { name: "In the Fire, 2024" }).click();
  await expect(page).toHaveURL("/art?work=in-the-fire");
  await page.getByRole("button", { name: "Next work" }).click();
  await expect(page).toHaveURL("/art?work=shattered");
  await page.goBack();
  await expect(page).toHaveURL("/art");
  await expect(selection(page)).toHaveCount(0);
  await page.goForward();
  await expect(selection(page)).toHaveAccessibleName("Shattered, 2024");
  await expect(page).toHaveTitle("Shattered — litt.");
  // Closing a restored work should leave it available via Forward again.
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/art");
  await page.goForward();
  await expect(selection(page)).toHaveAccessibleName("Shattered, 2024");
});

test("a deep-linked Field work stays in frame on resize", async ({ page }) => {
  await page.goto("/art?view=field&work=in-the-fire");
  await expect(selection(page)).toHaveAccessibleName("In the Fire, 2024");
  for (const [width, height] of [[390, 844], [844, 390], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    await expect(selection(page)).toBeInViewport({ ratio: 0.99 });
  }
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/art?view=field");
  await expect(selection(page)).toHaveCount(0);
});

test("Orb fills the overview and keeps the open work centered across sizes", async ({ page }) => {
  const desktop = { width: 1440, height: 900 };
  const phone = { width: 390, height: 844 };
  await page.setViewportSize(desktop);
  await page.goto("/art?view=orb");
  const orb = page.getByRole("application", { name: "Art orb" });
  const orbSize = () => orb.getByRole("button").evaluateAll((buttons) => {
    const bounds = buttons.map((button) => button.getBoundingClientRect());
    return {
      width: Math.max(...bounds.map((b) => b.right)) - Math.min(...bounds.map((b) => b.left)),
      height: Math.max(...bounds.map((b) => b.bottom)) - Math.min(...bounds.map((b) => b.top)),
    };
  });
  await expect.poll(async () => (await orbSize()).width).toBeGreaterThanOrEqual(desktop.width * 0.7);
  await page.setViewportSize(phone);
  await expect(async () => {
    const { width, height } = await orbSize();
    expect(width).toBeLessThan(phone.width);
    expect(width).toBeGreaterThanOrEqual(phone.width * 0.92);
    expect(height).toBeGreaterThan(phone.height / 2);
  }).toPass({ timeout: 5000 });

  await orb.press("Enter");
  const work = selection(page);
  const workWidth = () => work.evaluate((button) => button.getBoundingClientRect().width);
  const centerOffset = () => work.evaluate((button) => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return Math.hypot(x + width / 2 - innerWidth / 2, y + height / 2 - innerHeight / 2);
  });
  await expect.poll(centerOffset).toBeLessThan(2);
  const phoneWidth = await workWidth();
  await page.setViewportSize(desktop);
  await expect.poll(workWidth).toBeGreaterThan(phoneWidth);
  await expect.poll(centerOffset).toBeLessThan(2);
  await expect(work).toBeInViewport({ ratio: 0.99 });
});

for (const view of ["ring", "orb"]) {
  test(`${view} gradually fades works as they rotate away from the front`, async ({ page }) => {
    if (view === "orb") {
      // The DOM fallback exposes the opacity that WebGL normally draws on the canvas.
      await page.addInitScript(() => {
        const canvas = HTMLCanvasElement.prototype;
        canvas.getContext = new Proxy(canvas.getContext, {
          apply(getContext, element, args) {
            return args[0] === "webgl2" ? null : Reflect.apply(getContext, element, args);
          },
        });
      });
    }
    await page.goto(`/art?view=${view}`);
    const gallery = page.getByRole("application");
    const works = gallery.getByRole("button");
    const opacities = () => works.evaluateAll((buttons) =>
      buttons.map((button) => Number(getComputedStyle(button).opacity)),
    );
    await expect.poll(opacities).toContain(1);
    const before = await opacities();
    await gallery.dispatchEvent("wheel", { deltaX: 1000 });
    await expect.poll(async () => (await opacities())[before.indexOf(1)]).toBeLessThan(0.95);
    const after = await opacities();
    expect(after).toContain(1);
    expect(before[after.indexOf(1)]).toBeLessThan(0.95);
    // Count distinct tenths so small rounding differences don't pass as a gradient.
    const intermediate = after.filter((opacity) => opacity > 0.1 && opacity < 0.95);
    const levels = new Set(intermediate.map((opacity) => Math.round(opacity * 10)));
    expect(levels.size).toBeGreaterThan(3);

    if (view === "ring") {
      const faded = works.nth(after.indexOf(Math.min(...after)));
      await expect(faded).toBeInViewport();
      await expect(faded).toHaveJSProperty("tabIndex", 0);
      await expect(faded).toHaveCSS("pointer-events", "auto");
      await faded.focus();
      await expect(faded).toHaveCSS("opacity", "1");
      await gallery.focus();
      await expect(faded).not.toHaveCSS("opacity", "1");
    }
    // Enter opens the nearest work. Its neighbor should also become solid on selection.
    const front = works.nth(after.indexOf(1));
    await gallery.press("Enter");
    await expect(front).toHaveAttribute("aria-pressed", "true");
    await gallery.press("ArrowRight");
    await expect(front).toHaveAttribute("aria-pressed", "false");
    await expect(selection(page)).toHaveCSS("opacity", "1");
  });

  test(`${view} artwork stays clickable at the edge as it grows on hover`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/art?view=${view}`);
    const name = view === "ring" ? "In the Fire, 2024" : "Buzz, 2025";
    const piece = page.getByRole("button", { name }).and(page.locator(':not([tabindex="-1"])'));
    await expect(piece).toBeInViewport();
    const edge = await piece.evaluate((el, view) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      // Walk from the center to the actual edge of the tilted button.
      const dx = view === "ring" ? 0 : -1;
      let x = left + width / 2;
      let y = top + height / 2;
      while (el.contains(document.elementFromPoint(x + dx, y + 1))) {
        x += dx;
        y++;
      }
      return { x: x - 2 * dx, y: y - 2, width };
    }, view);
    await page.mouse.move(edge.x, edge.y);
    // A hover loop alternates between enlargement and hit testing.
    const enlargedUnderPointer = () => piece.evaluate((el, { x, y, width }) => {
      return el.getBoundingClientRect().width > width && el.contains(document.elementFromPoint(x, y));
    }, edge);
    await expect.poll(enlargedUnderPointer).toBe(true);
    await page.mouse.click(edge.x, edge.y);
    await expect(selection(page)).toHaveAccessibleName(name);
  });
}

test("motion pieces stay paused with reduced motion", async ({ page }) => {
  await page.goto("/art?view=orb&work=litopia");
  await expect(selection(page)).toHaveAccessibleName("Litopia, 2024");
  const video = selection(page).locator("video");
  await expect(video).toHaveJSProperty("paused", true);
  await expect(video).toHaveAttribute("preload", "none");
  await page.getByRole("button", { name: "Play video" }).click();
  await expect(video).toHaveJSProperty("paused", false);
  await expect(video).toHaveClass(/is-loaded/);
  await page.getByRole("button", { name: "Pause video" }).click();
  await expect(video).toHaveJSProperty("paused", true);
});

test("Ring turns queue up even when Enter interrupts the animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/art?work=in-the-fire");
  await expect(selection(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/art");
  for (const key of ["ArrowRight", "ArrowRight", "ArrowRight", "Enter"]) {
    await page.keyboard.press(key);
  }
  await expect(selection(page)).toHaveAccessibleName("Untitled I, 2024");
  await expect(page).toHaveURL("/art?work=untitled-i");
});

test("a drag started while switching to Field survives the transition", async ({ page }) => {
  await page.clock.install();
  await page.goto("/art");
  await expect(page.getByRole("application").getByRole("button").first()).toBeVisible();
  // Hold the transition in place until the real mouse press has landed.
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "Field", exact: true }).click();
  const field = page.locator(".field-viewport");
  await expect(field).toHaveClass(/is-transition-hidden/);
  await page.mouse.move(500, 360);
  await page.mouse.down();
  await page.clock.resume();
  await expect(field).not.toHaveClass(/is-transition-hidden/);

  const wall = field.locator(".field-world");
  const position = () => wall.evaluate((el) => el.getBoundingClientRect().x);
  const start = await position();
  await page.mouse.move(620, 360);
  await expect.poll(position).toBeCloseTo(start + 120);
  await page.mouse.up();
});

test("switching views mid-transition keeps the work open and interactive", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/art?work=shattered");
  await expect(selection(page)).toBeVisible();
  for (const name of ["Orb", "Ring", "Field"]) {
    await page.getByRole("button", { name, exact: true }).click();
  }
  await expect(page.getByRole("application", { name: "Art field" })).toBeVisible();
  await expect(selection(page)).toHaveAccessibleName("Shattered, 2024");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/art?view=field");
});

test("the index takes keyboard input without moving the open artwork", async ({ page }) => {
  await page.goto("/art?work=shattered");
  await expect(selection(page)).toBeVisible();
  const index = page.getByRole("button", { name: "Index", exact: true });
  const dialog = page.getByRole("dialog");
  await index.press("Enter");
  await dialog.getByRole("button", { name: "Close index" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(index).toHaveAttribute("aria-expanded", "false");
  await expect(selection(page)).toHaveAccessibleName("Shattered, 2024");
  await expect(index).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.getByRole("searchbox").fill("litopia");
  await expect(dialog.getByRole("status")).toHaveText("1 work");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL("/art?work=litopia");
  await expect(selection(page)).toHaveAccessibleName("Litopia, 2024");
});

test("pinching the Ring updates the artwork before release", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/art");
  const ring = page.getByRole("application", { name: "Art ring" });
  const piece = ring.getByRole("button", { name: "In the Fire, 2024" });
  await expect(piece).toBeInViewport();
  const width = () => piece.evaluate((el) => el.getBoundingClientRect().width);
  const initial = await width();
  const finger = (pointerId: number, clientX: number) => ({
    pointerType: "touch", pointerId, clientX, clientY: 400,
  });
  await ring.dispatchEvent("pointerdown", finger(1, 150));
  await ring.dispatchEvent("pointerdown", finger(2, 240));
  await ring.dispatchEvent("pointermove", finger(2, 360));
  await expect.poll(width).toBeGreaterThan(initial * 1.1);
  await ring.dispatchEvent("pointerup", finger(1, 150));
  await ring.dispatchEvent("pointerup", finger(2, 360));
  await expect(selection(page)).toHaveCount(0);
});
