-- Short LLM summary "what is wrong and why" (one sentence), shown above the
-- detailed feedback and in the history, so the main problem is visible at a glance.
ALTER TABLE attempts ADD COLUMN summary TEXT NOT NULL DEFAULT '';
