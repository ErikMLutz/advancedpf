---
name: review-change
description: How every change to this repository gets checked, reviewed and merged. Use before opening or merging any pull request.
---

# Review a change

Claude looks after the quality of this repository; the owner decides what the product does. Nothing is merged on the
author's word, not even a small fix.

## 1. Before the pull request

- Work on a branch. Fix a bug by first writing a test that fails because of it.
- Run `just check`: every test that runs without Docker.
- **Use the change yourself** with `node test/harness.mjs`, in the scenarios it touches, and look at the screenshots. Try what the
  tests don't: odd input, the back button, a reload halfway, the other screen size.

## 2. Separate reviewers

Start these agents at the same time, each with fresh eyes. Give them the branch and what the change is for, not your own
opinion of it.

| Agent | When |
|---|---|
| `review-correctness` | every change to code |
| `review-privacy` | every change, and the pull request text |
| `review-tests` | every change to code or tests |
| `review-money` | anything that can change a number on the page |
| `review-ui` | anything that can change what the user sees |

If the agent types aren't available, start general agents with the text of `.claude/agents/<name>.md` as the task.

Check each finding yourself: reviewers are sometimes wrong. Fix every **must fix** and **should fix**, or write in the pull request
why not. After a fix that changes how the code works, run the reviewers it concerns again.

## 3. Merge

All of these must hold:

- every CI job passed on the newest commit
- no open **must fix** or **should fix**
- the pull request says what was checked by hand and what each reviewer found, without private details
- nothing in it needs the owner first

**Ask the owner first** when a change would alter numbers they already see, remove or rework something they use, loosen privacy or
sign-in, change how encrypted data is stored, or send anything to a new outside service.

## 4. Afterwards

- Check that the image was published and that the updated app works. Never open real data to do so.
- A bug that got through is a gap in this process: add the test, scenario or reviewer question that would have caught it.
