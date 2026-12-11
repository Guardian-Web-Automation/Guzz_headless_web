/**
 * The search overlay opened from the header: input, trending chips, product
 * suggestions and the "search for" link.
 */
import { expect, Locator, Response } from '@playwright/test';
import { brand } from '../../brand.config';
import { BasePage, escapeRegExp } from '../BasePage';

const sel = brand.selectors.searchDrawer;

/**
 * How long the suggestion provider says its rate-limit window has left,
 * in ms, or `undefined` when it does not say anything usable.
 *
 * The endpoint publishes `ratelimit-policy: 20;w=60` and counts
 * `ratelimit-reset` down in seconds, so a figure outside that window is
 * not one to wait on — better to fail naming the 429 than to sit idle.
 */
function rateLimitWindow(response: Response): number | undefined {
  const headers = response.headers();
  const seconds = Number(headers['ratelimit-reset'] ?? headers['retry-after']);

  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60) {
    return undefined;
  }

  // A second past the reset, so the retry lands inside the new window.
  return (seconds + 1) * 1_000;
}

export class SearchDrawer extends BasePage {
  readonly root = this.page.locator(sel.root);
  readonly overlay = this.root.locator(sel.overlay).first();
  readonly panel = this.root.locator(sel.panel).first();
  readonly field = this.root.locator(sel.field).first();
  readonly label = this.root.locator(sel.label).first();
  readonly input = this.root.locator(sel.input).first();
  readonly clearButton = this.root.locator(sel.clearButton).first();
  readonly submitButton = this.root.locator(sel.submitButton).first();
  readonly closeButton = this.root.locator(sel.closeButton).first();

  // Suggestions
  readonly body = this.root.locator(sel.body).first();
  readonly sections = this.root.locator(sel.section);
  readonly headings = this.root.locator(sel.heading);
  readonly chips = this.root.locator(sel.chip);
  readonly cards = this.root.locator(sel.card);
  readonly searchForButton = this.root.locator(sel.searchForButton).first();

  async waitUntilOpen(): Promise<void> {
    await expect(this.page.locator(sel.openRoot)).toBeVisible();
  }

  async waitUntilClosed(): Promise<void> {
    await expect(this.page.locator(sel.openRoot)).toBeHidden();
  }

  async isOpen(): Promise<boolean> {
    return this.page.locator(sel.openRoot).isVisible();
  }

  /**
   * Types a term and waits for the suggestion overlay to finish rendering.
   * The trending chips and the search-for link appear before the product
   * suggestions come back, so waiting on those alone reads a half-built
   * overlay. Pass `expectProducts: false` for a term with no matches.
   *
   * Watches the suggestion call itself as well as the DOM, so a run the
   * provider turns away is reported as that rather than as an overlay
   * with nothing in it.
   */
  async type(
    term: string,
    options: { expectProducts?: boolean } = {},
  ): Promise<void> {
    let response = await this.issue(term);

    // The provider allows 20 autocomplete calls a minute per IP and the
    // storefront swallows a refusal, rendering its empty state and never
    // asking again — so a run that overlaps another reads as an overlay
    // that simply has no suggestions. Wait out the window the provider
    // itself declares and ask once more.
    if (response?.status() === 429) {
      const wait = rateLimitWindow(response);

      if (wait === undefined) {
        throw new Error(this.rateLimited(term, response));
      }

      // Clear the field first: re-filling the same value leaves the input
      // untouched, and the overlay only queries on a change.
      await this.input.fill('');
      await this.page.waitForTimeout(wait);

      response = await this.issue(term);
    }

    if (response?.status() === 429) {
      throw new Error(this.rateLimited(term, response));
    }

    await expect(this.searchForButton).toBeVisible();

    if (options.expectProducts !== false) {
      await expect(this.cards.first()).toBeVisible();
    }
  }

  /**
   * Types the term and hands back the suggestion call it triggers, or
   * `undefined` if the overlay issued none.
   *
   * The overlay waits on this response before it renders any card, so
   * reading it is what tells a failure apart: suggestions refused by the
   * provider look exactly like suggestions that do not exist.
   */
  private async issue(term: string): Promise<Response | undefined> {
    const response = this.page
      .waitForResponse(
        (candidate) =>
          brand.api.searchAutocomplete.test(candidate.url()) &&
          new URL(candidate.url()).searchParams.get('q') === term,
        { timeout: 15_000 },
      )
      .catch(() => undefined);

    await this.input.fill(term);

    return response;
  }

  private rateLimited(term: string, response: Response): string {
    return (
      `Suggestions for "${term}" were refused with HTTP ${response.status()} ` +
      `(rate limit ${response.headers()['ratelimit-policy'] ?? 'unknown'} per IP); ` +
      'the storefront renders its empty state instead of retrying'
    );
  }

  /** Suggestion section headings, in render order. */
  async sectionHeadings(): Promise<string[]> {
    return (await this.headings.allInnerTexts()).map((heading) =>
      heading.trim(),
    );
  }

  chip(name: string): Locator {
    return this.chips.filter({ hasText: name }).first();
  }

  card(name: string): Locator {
    return this.cards.filter({ hasText: name }).first();
  }

  cardImage(name: string): Locator {
    return this.card(name).locator(sel.cardImage);
  }

  cardTitle(name: string): Locator {
    return this.card(name).locator(sel.cardTitle);
  }

  cardPrice(name: string): Locator {
    return this.card(name).locator(sel.cardPrice);
  }

  cardAddButton(name: string): Locator {
    return this.card(name).locator(sel.cardAddButton);
  }

  async cardPriceValue(name: string): Promise<number> {
    return this.priceOf(this.cardPrice(name));
  }

  /** Submits the term and waits for the results page. */
  async submit(term: string): Promise<void> {
    await this.input.fill(term);
    await this.input.press('Enter');
    await this.waitForResultsPage();
  }

  async waitForResultsPage(): Promise<void> {
    await this.page.waitForURL(new RegExp(escapeRegExp(brand.paths.search)));
    await this.page.waitForLoadState('domcontentloaded');

    // The URL and the document arrive before the results do: the heading is
    // rendered once the search request comes back, so returning here left
    // callers asserting against a page that had not filled in yet.
    await expect(
      this.page.locator(brand.selectors.searchPage.resultCount).first(),
    ).toBeVisible({ timeout: 30_000 });
  }

  async close(): Promise<void> {
    await this.closeButton.click();
    await this.waitUntilClosed();
  }
}
