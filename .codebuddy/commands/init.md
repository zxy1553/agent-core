# Phase 0 -- Context Recovery

Execute the following steps in order to restore project context:

1. Read `.codebuddy/feature_list.json` -- understand current task status, dependencies, and which tasks pass/fail.
2. Read `.codebuddy/progress.md` -- understand recent development history and timeline.
3. Run `git log --oneline -n 15` -- review recent commits.
4. Run `git status` -- check working tree state (uncommitted changes, staged files).
5. Run `. .\.codebuddy\init.sh` (via git bash) or execute the equivalent checks inline:
   - Node.js / npm / TypeScript versions
   - Whether `node_modules` and `dist/` exist
   - Whether `.env` is present with required keys
6. Read `TODO.md` -- understand the roadmap and next priorities.
7. Summarize the current state to the user:
   - Which tasks are in progress / completed / blocked
   - Any uncommitted changes
   - Environment warnings (missing deps, build, config)
   - Recommended next step