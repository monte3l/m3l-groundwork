---
name: working-tracker-items
description: >-
  Takes one item of the private Jira tracker (an M3L key) from reading to a
  close-out the tracker can trust: reads the item and its comments, checks it
  against the work-item rules, decides whether it needs a change, no change or
  is blocked, does the work through the repository's own skills, and ends with
  a result comment and only the transitions the evidence supports. Use for
  /working-tracker-items, "review and address M3L-123", "work on Jira item
  M3L-456", "pick up M3L-789", "close out M3L-123, the PR merged", "what does
  M3L-456 need", or any request that names an M3L key as the work to do, even
  when it only says "address" or "look at" it. Not for filing new items or
  syncing documents into Jira: that is triaging-tracker.
---

# working-tracker-items

Work in this organization is scheduled in a private Jira project (key `M3L`)
and done in public repositories. Without one path from the item to the merge
and back, each session decides on its own whether to comment, whether to move
the item, and what a "no change needed" result looks like, so the tracker
stops saying what is really done. This skill is that one path. It calls the
skills a repository already has for the git and pull-request steps and adds
only what is about the tracker.

The policy it follows is `blueprint/tracking.md` ("Public intake and internal
planning") and `blueprint/work-items.md` in `monte3l/.github`. In another
repository, read them from a `.github` checkout beside this one, or with
`gh api repos/monte3l/.github/contents/blueprint/work-items.md --jq .content`
(base64). Read them rather than relying on memory: they change.

## Two rules that hold throughout

- **Nothing private crosses into public text.** A pull request, commit, issue
  comment or `ROADMAP.md` line carries the key (`M3L-123`, or `tracker: M3L-123`)
  and nothing else from the item: not its summary, description, comments,
  dates or assignee. The repositories are public and the tracker is not.
- **Jira writes in `M3L` need no extra approval,** but each one is stated in
  the report. A write anywhere else (`M3LI`, Confluence, another project) is
  the owner's call: ask first.

## Steps

### 1. Read the item

Through the Atlassian connector: find the site (`getAccessibleAtlassianResources`),
then `getJiraIssue` for the key and `listJiraIssueComments`. Note the type,
component (the repository), labels, parent, `## Done when` checklist and any
`## Open questions`. Comments often change the scope: read all of them.

If the connector is missing or signed out, stop and say so. Do not look for
another way into Jira.

If the item's component is another repository than the current one, say so
and continue only if the user confirms, because each repository has its own
CLAUDE.md, checks and guards.

### 2. Check it is ready

Apply the **Completeness** section of `work-items.md`. A blocking case (no
verifiable `## Done when`, a Bug with no steps, a Story with no parent, and
the rest of that table) means the item cannot be worked as written: report
what is missing as questions for its owner and stop. Do not guess the missing
part, and do not rewrite the item: restyling belongs to triaging-tracker.

Advisory points do not stop the work. Carry them into the report.

### 3. Decide the outcome

Look at the repository before deciding: the item may describe a state that is
already fixed, or a premise that is wrong. Look for earlier work on the key
first, because sessions often stop halfway and a fresh branch would redo or
fight it: `git log --all --grep <KEY>`, local branches and worktrees
(`git worktree list`, including locked ones whose folder is gone), and pull
requests whose body names the key (`gh pr list --search <KEY> --state all`, as
its own Bash call). Build on what exists, or say why not.

| Outcome | When | What follows |
| --- | --- | --- |
| **Change** | Some `## Done when` result needs a commit | Step 4 |
| **No change needed** | Every result already holds, or the premise is wrong | Step 5 with the evidence: file and line, command output, a link |
| **Blocked** | A result needs something only a person can provide (a secret, an account, a decision, a manual setting) | Do every part that is not blocked, then step 5 naming exactly what is missing and who can provide it |

Several outcomes can apply to one item: say which result falls where.

Tell the user the outcome and the plan before writing anything, and move the
item to **In Progress** when work starts (use `getTransitionsForJiraIssue`
for the exact transition name, and skip it if the item is already there).

### 4. Do the change

Use the repository's own path, in this order of preference:

1. `starting-work`, if the repository has it, for the branch and the gate.
2. A worktree off a freshly fetched `origin/main` (`EnterWorktree`, or the
   repository's helper such as `bin/wt.sh`). Never the shared checkout.
3. The repository's verify command, from its CLAUDE.md, before committing.
4. `writing-commits` and `creating-prs`. The pull request body carries the
   key, as the template's tracker line or a `tracker: M3L-123` line. It may
   start as a draft while the checks run.

Watch the checks with `watching-pr-checks` if the repository has it. Once they
pass, mark a draft ready for review (`gh pr ready <number>`) without waiting to
be asked, because a draft cannot be merged and looks unfinished to its
reviewer. Leave it a draft only if the user asked for that. Never merge: the
merge is the owner's decision.

### 5. Close out

When the work merges (or now, for **No change needed** and **Blocked**), run
`finishing-work` for a merged pull request, then write one comment on the
item with:

- the outcome, in one line;
- the evidence: the pull request link, or for no change what was checked;
- each `## Done when` result, marked met or not met;
- what is blocked and on whom, if anything.

Then transition by this table. The rule behind it: an item moves to **Done**
only when every `## Done when` result is met and there is evidence for each,
because a **Done** item with no evidence is non-compliant (`work-items.md`).

| Situation | Transition |
| --- | --- |
| Every result met, change merged | **Done** |
| Every result already held, no change needed | **Done**, with the evidence comment |
| An **Epic** | Leave it: its children close it |
| Some results met, others blocked or pending (a trial still running, a release not out) | Leave it **In Progress**, and the comment says what remains |
| Blocked before any work | Leave the status, comment the blocker |

If a linked GitHub issue exists and the pull request did not close it with
`Closes #N`, close it as completed with a comment carrying only the key.

### 6. Follow-ups

Work found along the way that is out of scope becomes a new `M3L` item, never
a silent extra in the same pull request. Propose each one to the user with a
title written by the **Summary** rules, and create it only when they agree,
with triaging-tracker's templates. Do not leave follow-ups only in the chat.

### 7. Report

One short message: the outcome, the pull request (or evidence), each Jira
write made (comment, transition, new item, with keys), and what was not
checked.
