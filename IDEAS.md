# xTracker: ideas for v1.1

**Status:** proposal, nothing built · **Date:** 2026-12-30
Based on `README.md` and the locked v1.0 `SPEC.md`, not on the code. Neither file is changed.

## The idea in one line

xTracker already picks the best task for your free time. v1.1 should also limit **what is allowed to compete for that time**.

## 1. Agreed

### Total cap of 3 active initiatives
The v1.0 cap is 2 per domain. With 6 domains, that allows 12 at once. Across all domains, allow only:

- **Main:** gets most of your project time.
- **Small:** a lighter second project.
- **Trial:** something you're unsure about, tested for one cycle.

Domains without an initiative run on habits only.

### Sort by type and reason
| Type | Where it goes |
|---|---|
| Finish: has a clear end | Initiative |
| Maintain: ongoing | Habit |
| Curious: just interesting | Idea Vault |

Before an initiative becomes active, ask why it's there:

- **Want to:** can be active.
- **Have to:** can be active, kept as small as possible.
- **Feel I should:** can't be active until restated as a want or a real obligation.

### Rhythm
| When | What happens |
|---|---|
| Weekly, 10 min | Check progress and choose next steps |
| Every 3 weeks | Decide on each initiative: finish, continue, park or drop |
| Every 3 months | Four cycles (12 weeks), then a week for review and rest |
| Every 6 months | Big meeting: review life goals and choose the leading domains |

There is no monthly goal allocation, because months don't line up with 3-week cycles.

## 2. What the spec shows

| Idea | In v1.0 spec | Gap |
|---|---|---|
| Total cap | Per-domain cap, configurable | No total cap |
| Main / small / trial | Not mentioned | New field |
| Reason | Not mentioned | New field |
| Clear "done" | Not mentioned | New field |
| End-of-cycle decision | Weekend Mode reviews progress | No forced decision, no "dropped" state |
| 3-month review | Quarterly Sit-Down | Add the review and rest week |
| 6-month meeting | 6-month horizon exists | No meeting for it |

## 3. New suggestions from reading the spec

- **Protect the main project.** Compass learns from what you accept and skip, so it could learn to avoid hard but important work. Give Main a fixed boost that learning can't remove.
- **Plan one cycle firmly.** The Quarterly Sit-Down creates four cycles. Commit to the first and keep the other three as drafts.
- **Limit "continue".** After two cycles in a row, an initiative needs a smaller "done" or gets parked.
- **Treat dropping as a result.** Save one line on what you learned, so it doesn't look like failure.
- **Be careful with Gemini.** The spec calls Gemini from the browser and recommends dummy data on the free tier. Assume triaged text leaves the device until the code is checked. Keep it off for private goals.

## 4. How to continue

### Step 1: Set up, by 3 January
- [ ] Open the live app and onboard one device.
- [ ] Test with dummy data: capture, merge, get a recommendation, complete it, log the time.
- [ ] Privately list your projects and sort them using section 1.
- [ ] Choose one Main, one Small and one Trial, and write one sentence on what "done" means for each.
- [ ] Put everything else in Hibernating or the Idea Vault.

If onboarding or sync fails, fix only that. Use paper for the first cycle if needed.

### Step 2: Use it, 4 to 24 January
- Add no features during this cycle.
- Follow the total cap by hand. Put the reason and "done" in each initiative's description.
- Keep a short list of moments when the app got in your way.

### Step 3: Decide, 24 January
- Choose finish, continue, park or drop for all three.
- Build only what the list shows you missed.

### Likely build order
1. Total cap with Main, Small and Trial slots
2. Reason and "done" questions before activation
3. End-of-cycle decision, including a "dropped" state
4. Main project boost in Compass
5. 6-month meeting

Items 1 to 3 change the stored data, so they need a schema migration.

### Dates for the first quarter
- Cycle 1: 4 to 24 January
- Cycle 2: 25 January to 14 February
- Cycle 3: 15 February to 7 March
- Cycle 4: 8 to 28 March
- Review and rest: 29 March to 4 April
- First 6-month meeting: 28 June to 4 July

## 5. Still open

- Does work on xTracker itself use one of the 3 slots? Suggested: yes.
- Money and rest have no domain of their own. Suggested: put money under admin and make rest a habit.
