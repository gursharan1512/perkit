# Chrome Web Store submission

Everything for the listing is here. The developer account, the one-time $5 fee and pressing Submit are yours.

| File | Where it goes in the dashboard |
| --- | --- |
| `perkit-<version>.zip` (make it with `sh dev/store/zip.sh`) | Package → Upload new package |
| `listing.md` | Store listing tab: description, category, language |
| `store-icon-128.png` | Store listing → Store icon |
| `screenshots/1-…5-*.png` (1280×800) | Store listing → Screenshots, in this order |
| `privacy-tab.md` | Privacy practices tab |

## On submission day
1. Run `node dev/tests/all.mjs` (0 failed) and `sh dev/store/zip.sh`.
2. Make the GitHub repository public (after the pre-publish check), so PRIVACY.md has a public address.
3. In the dashboard: upload the zip, fill in both tabs from the files above, and add the privacy policy link.
4. Under Distribution, choose **Unlisted** first: only people with the link can install it. Make it Public later.
5. Submit for review. Reviews of extensions with access to bank sites can take a few days or longer.

Screenshots come from made-up data (`node dev/store/shots.mjs` makes them again after design changes).
The promo tiles (440×280, 1400×560) are optional and not made yet.
