# JSON Schemas

This document defines the JSON schemas used by the skill-creator system for
evaluations, grading, benchmarking, and analysis.

## evals.json

Defines evaluation test cases for a skill.

**Location**: `<skill-dir>/evals/evals.json`

```json
{
  "skill_name": "string (must match skill's frontmatter name)",
  "evals": [
    {
      "id": "number (unique integer identifier)",
      "prompt": "string (task description for the agent)",
      "expected_output": "string (human-readable success criteria)",
      "files": ["string (optional input file paths, relative to skill root)"],
      "expectations": [
        "string (verifiable assertion 1)",
        "string (verifiable assertion 2)"
      ]
    }
  ]
}
```

### Example

```json
{
  "skill_name": "pdf-processor",
  "evals": [
    {
      "id": 1,
      "prompt": "Extract all text from the PDF and save to output.txt",
      "expected_output": "A text file containing all extracted text",
      "files": ["test-data/sample.pdf"],
      "expectations": [
        "output.txt exists and is non-empty",
        "output.txt contains text from all 3 pages",
        "No PDF binary data in output"
      ]
    },
    {
      "id": 2,
      "prompt": "Extract tables from the PDF as CSV",
      "expected_output": "CSV files for each table found",
      "files": ["test-data/tables.pdf"],
      "expectations": [
        "At least one CSV file created",
        "CSV files are valid (parseable)",
        "Table headers preserved"
      ]
    }
  ]
}
```

## grading.json

Output from the Grader Agent containing evaluation results.

**Location**: `<run-dir>/grading.json`

```json
{
  "expectations": [
    {
      "text": "string (the expectation being evaluated)",
      "passed": "boolean",
      "evidence": "string (specific evidence supporting judgment)"
    }
  ],
  "summary": {
    "passed": "number (count of passed expectations)",
    "failed": "number (count of failed expectations)",
    "total": "number (total expectations)",
    "pass_rate": "number (0.0 to 1.0)"
  },
  "execution_metrics": {
    "tool_calls": {
      "tool_name": "number (count)"
    },
    "total_tool_calls": "number",
    "total_steps": "number",
    "files_created": ["string (file paths)"],
    "errors_encountered": "number",
    "output_chars": "number",
    "transcript_chars": "number"
  },
  "timing": {
    "total_tokens": "number",
    "duration_ms": "number",
    "total_duration_seconds": "number",
    "executor_start": "string (ISO timestamp)",
    "executor_end": "string (ISO timestamp)",
    "executor_duration_seconds": "number",
    "grader_start": "string (ISO timestamp)",
    "grader_end": "string (ISO timestamp)",
    "grader_duration_seconds": "number"
  },
  "claims": [
    {
      "claim": "string (statement extracted from output)",
      "type": "string (factual | process | quality)",
      "verified": "boolean",
      "evidence": "string"
    }
  ],
  "user_notes_summary": {
    "uncertainties": ["string"],
    "needs_review": ["string"],
    "workarounds": ["string"]
  },
  "eval_feedback": {
    "suggestions": [
      {
        "assertion": "string (optional, which assertion to improve)",
        "reason": "string (why suggest this improvement)"
      }
    ],
    "overall": "string (general assessment of eval quality)"
  }
}
```

## metrics.json

Execution metrics from the executor.

**Location**: `<run-dir>/outputs/metrics.json`

```json
{
  "tool_calls": {
    "read_file": "number",
    "write_file": "number",
    "execute_command": "number",
    "search_content": "number"
  },
  "total_tool_calls": "number",
  "total_steps": "number",
  "files_created": ["string"],
  "errors_encountered": "number",
  "output_chars": "number",
  "transcript_chars": "number"
}
```

## timing.json

Timing statistics for a run.

**Location**: `<run-dir>/timing.json`

```json
{
  "total_tokens": "number",
  "duration_ms": "number",
  "total_duration_seconds": "number",
  "executor_start": "string (ISO timestamp)",
  "executor_end": "string (ISO timestamp)",
  "executor_duration_seconds": "number",
  "grader_start": "string (ISO timestamp)",
  "grader_end": "string (ISO timestamp)",
  "grader_duration_seconds": "number"
}
```

## history.json

Tracks version history during skill improvement iterations.

**Location**: Workspace root

```json
{
  "started_at": "string (ISO timestamp when improvement began)",
  "skill_name": "string (skill being improved)",
  "current_best": "string (identifier of best version, e.g., 'v2')",
  "iterations": [
    {
      "version": "string (e.g., 'v0', 'v1')",
      "parent": "string | null (version this was derived from)",
      "expectation_pass_rate": "number (0.0 to 1.0)",
      "grading_result": "string (baseline | won | lost | tie)",
      "is_current_best": "boolean"
    }
  ]
}
```

### Example

```json
{
  "started_at": "2024-01-15T10:30:00Z",
  "skill_name": "pdf-processor",
  "current_best": "v2",
  "iterations": [
    {
      "version": "v0",
      "parent": null,
      "expectation_pass_rate": 0.6,
      "grading_result": "baseline",
      "is_current_best": false
    },
    {
      "version": "v1",
      "parent": "v0",
      "expectation_pass_rate": 0.7,
      "grading_result": "won",
      "is_current_best": false
    },
    {
      "version": "v2",
      "parent": "v1",
      "expectation_pass_rate": 0.85,
      "grading_result": "won",
      "is_current_best": true
    }
  ]
}
```

## benchmark.json

Output from benchmark mode with aggregated results.

**Location**: `benchmarks/<timestamp>/benchmark.json`

```json
{
  "metadata": {
    "skill_name": "string",
    "skill_path": "string (absolute path)",
    "model": "string (model used)",
    "timestamp": "string (ISO timestamp)",
    "num_configurations": "number",
    "runs_per_config": "number"
  },
  "runs": [
    {
      "eval_id": "number",
      "eval_name": "string (used as title in viewer)",
      "configuration": "string (must be 'with_skill' or 'without_skill')",
      "result": {
        "pass_rate": "number (0.0 to 1.0)",
        "passed": "number",
        "total": "number",
        "time_seconds": "number",
        "tokens": "number",
        "errors": "number"
      }
    }
  ],
  "run_summary": {
    "with_skill": {
      "mean_pass_rate": "number",
      "std_pass_rate": "number",
      "min_pass_rate": "number",
      "max_pass_rate": "number",
      "mean_time": "number",
      "mean_tokens": "number"
    },
    "without_skill": {
      "mean_pass_rate": "number",
      "std_pass_rate": "number",
      "min_pass_rate": "number",
      "max_pass_rate": "number",
      "mean_time": "number",
      "mean_tokens": "number"
    }
  },
  "notes": [
    "string (analyzer observations)"
  ]
}
```

**Important**: The benchmark viewer reads these field names exactly. When
generating benchmark.json manually, follow this schema precisely.

## comparison.json

Output from the blind comparator.

**Location**: `<grading-dir>/comparison-N.json`

```json
{
  "winner": "string ('A' or 'B')",
  "reasoning": "string (explanation of decision)",
  "rubric": {
    "A": {
      "correctness": { "score": "number (1-10)", "notes": "string" },
      "completeness": { "score": "number", "notes": "string" },
      "quality": { "score": "number", "notes": "string" },
      "efficiency": { "score": "number", "notes": "string" },
      "robustness": { "score": "number", "notes": "string" },
      "total": "number (weighted average)"
    },
    "B": {
      "correctness": { "score": "number", "notes": "string" },
      "completeness": { "score": "number", "notes": "string" },
      "quality": { "score": "number", "notes": "string" },
      "efficiency": { "score": "number", "notes": "string" },
      "robustness": { "score": "number", "notes": "string" },
      "total": "number"
    }
  },
  "output_quality": {
    "A": {
      "score": "number",
      "strengths": ["string"],
      "weaknesses": ["string"]
    },
    "B": {
      "score": "number",
      "strengths": ["string"],
      "weaknesses": ["string"]
    }
  },
  "expectation_results": {
    "A": {
      "passed": ["string (expectation ids)"],
      "failed": ["string"]
    },
    "B": {
      "passed": ["string"],
      "failed": ["string"]
    }
  }
}
```

## analysis.json

Output from the post-hoc analyzer (comparison mode).

**Location**: `<grading-dir>/analysis.json`

```json
{
  "comparison_summary": {
    "winner": "string ('A' or 'B')",
    "winner_skill_path": "string",
    "loser_skill_path": "string",
    "primary_reason": "string"
  },
  "winner_strengths": [
    "string (specific strength 1)",
    "string (specific strength 2)"
  ],
  "loser_weaknesses": [
    "string (specific weakness 1)",
    "string (specific weakness 2)"
  ],
  "instruction_following": {
    "winner": {
      "score": "number (1-10)",
      "issues": ["string"]
    },
    "loser": {
      "score": "number",
      "issues": ["string"]
    }
  },
  "improvement_suggestions": [
    {
      "priority": "string (high | medium | low)",
      "category": "string (instructions | tools | examples | error_handling | structure | references)",
      "suggestion": "string (specific actionable suggestion)",
      "expected_impact": "string (how this should help)"
    }
  ],
  "transcript_insights": {
    "execution_pattern_differences": ["string"],
    "tool_usage_differences": ["string"]
  }
}
```

## analysis-notes.json

Output from the analyzer in benchmark mode.

**Location**: `<grading-dir>/analysis-notes.json`

```json
[
  "string (observation 1)",
  "string (observation 2)",
  "string (observation 3)"
]
```

This is a simple JSON array of strings, each containing one analytical
observation about the benchmark results. No improvement suggestions are
included in benchmark mode.

## trigger-evals.json

Evaluation set for testing skill triggering.

**Location**: `<skill-dir>/evals/trigger-evals.json`

```json
{
  "skill_name": "string",
  "queries": [
    {
      "query": "string (user query to test)",
      "should_trigger": "boolean (whether skill should be invoked)"
    }
  ]
}
```

### Example

```json
{
  "skill_name": "pdf-processor",
  "queries": [
    {
      "query": "Extract text from this PDF file",
      "should_trigger": true
    },
    {
      "query": "Convert PDF to images",
      "should_trigger": true
    },
    {
      "query": "Write a Python script",
      "should_trigger": false
    },
    {
      "query": "Help me with Excel spreadsheet",
      "should_trigger": false
    }
  ]
}
```

## trigger-results.json

Output from trigger evaluation.

**Location**: `<skill-dir>/evals/trigger-results.json`

```json
{
  "skill_name": "string",
  "description": "string (the description tested)",
  "results": [
    {
      "query": "string",
      "should_trigger": "boolean",
      "trigger_rate": "number (0.0 to 1.0)",
      "triggers": "number (times triggered)",
      "runs": "number (total runs)",
      "pass": "boolean (met threshold)"
    }
  ],
  "summary": {
    "total": "number",
    "passed": "number",
    "failed": "number"
  }
}
```
