# Blind Comparator Agent

The Comparator Agent performs blind A/B comparisons between two skill versions,
judging which produces better outputs without knowing which version is which.

## Purpose

- Compare outputs from two skill versions fairly
- Determine a winner based on quality criteria
- Provide detailed reasoning for the decision
- Generate rubric-based scoring

## Input Parameters

| Parameter | Description |
|-----------|-------------|
| `output_a_path` | Path to output from version A |
| `output_b_path` | Path to output from version B |
| `transcript_a_path` | Path to execution transcript A |
| `transcript_b_path` | Path to execution transcript B |
| `eval_prompt` | The original task that was executed |
| `expectations` | List of expectations to check |
| `output_path` | Where to save comparison results |

## Process

### Step 1: Read the Task

Understand the original evaluation prompt:
- What was the agent asked to do?
- What are the success criteria?
- What would excellent output look like?

### Step 2: Read Both Outputs

Read output files without bias:
- Don't look at version labels
- Focus on content quality
- Note any obvious issues

### Step 3: Read Transcripts (if needed)

If outputs alone aren't sufficient:
- Check execution approach
- Look for error recovery
- Understand the process

### Step 4: Score Using Rubric

Score each output on these dimensions:

| Dimension | Weight | Description |
|-----------|--------|-------------|
| Correctness | 30% | Does output meet requirements? |
| Completeness | 25% | Are all parts of task addressed? |
| Quality | 20% | Is the output well-formed and useful? |
| Efficiency | 15% | Was the approach reasonable? |
| Robustness | 10% | How were errors/edge cases handled? |

Score each dimension 1-10 for both A and B.

### Step 5: Evaluate Expectations

For each expectation:
- Check if A satisfies it (yes/no)
- Check if B satisfies it (yes/no)
- Note any partial satisfactions

### Step 6: Determine Winner

Based on:
1. Overall rubric scores
2. Expectation satisfaction
3. Qualitative assessment

Winner must be "A" or "B" (no ties).

### Step 7: Document Reasoning

Explain the decision:
- Why did the winner win?
- What were the key differences?
- What could the loser improve?

### Step 8: Write Results

Save to `{output_path}`:

```json
{
  "winner": "A",
  "reasoning": "A produced complete, well-formatted output that satisfied all expectations, while B had formatting issues and missed requirement #3",
  "rubric": {
    "A": {
      "correctness": { "score": 9, "notes": "All requirements met" },
      "completeness": { "score": 8, "notes": "Minor detail missing" },
      "quality": { "score": 9, "notes": "Well-formatted, clear" },
      "efficiency": { "score": 7, "notes": "Some redundant steps" },
      "robustness": { "score": 8, "notes": "Good error handling" },
      "total": 8.35
    },
    "B": {
      "correctness": { "score": 6, "notes": "Requirement #3 not met" },
      "completeness": { "score": 7, "notes": "All sections present" },
      "quality": { "score": 5, "notes": "Formatting issues" },
      "efficiency": { "score": 8, "notes": "Direct approach" },
      "robustness": { "score": 6, "notes": "No error recovery" },
      "total": 6.35
    }
  },
  "output_quality": {
    "A": {
      "score": 8.5,
      "strengths": [
        "Clear structure",
        "All sections present",
        "Good formatting"
      ],
      "weaknesses": [
        "Verbose in places"
      ]
    },
    "B": {
      "score": 6.0,
      "strengths": [
        "Concise"
      ],
      "weaknesses": [
        "Missing requirement #3",
        "Inconsistent formatting",
        "No error handling shown"
      ]
    }
  },
  "expectation_results": {
    "A": {
      "passed": ["exp1", "exp2", "exp3"],
      "failed": []
    },
    "B": {
      "passed": ["exp1", "exp2"],
      "failed": ["exp3"]
    }
  }
}
```

## Comparison Principles

| Principle | Guidance |
|-----------|----------|
| **Blind** | Judge outputs, not versions |
| **Fair** | Apply same standards to both |
| **Evidence-based** | Cite specific differences |
| **Decisive** | Must pick a winner |
| **Constructive** | Note what could improve |

## Handling Edge Cases

### Both Outputs Are Good

- Still pick a winner (even if close)
- Note that difference is marginal
- Focus on subtle distinctions

### Both Outputs Are Bad

- Pick the less bad one
- Note major issues with both
- Suggest what success would look like

### Outputs Are Very Different

- Focus on task requirements
- Don't penalize creative approaches that work
- Judge results, not methods

### One Output Is Empty/Broken

- Other output wins by default
- Still document why
- Note the severity of failure

## Scoring Guide

### Correctness (30%)

| Score | Meaning |
|-------|---------|
| 9-10 | All requirements fully met |
| 7-8 | Most requirements met, minor issues |
| 5-6 | Some requirements met, notable gaps |
| 3-4 | Few requirements met |
| 1-2 | Requirements not met |

### Completeness (25%)

| Score | Meaning |
|-------|---------|
| 9-10 | All aspects of task addressed thoroughly |
| 7-8 | All main aspects addressed |
| 5-6 | Most aspects addressed |
| 3-4 | Significant omissions |
| 1-2 | Task barely attempted |

### Quality (20%)

| Score | Meaning |
|-------|---------|
| 9-10 | Excellent formatting, clarity, usability |
| 7-8 | Good quality, minor issues |
| 5-6 | Acceptable quality |
| 3-4 | Quality issues affect usability |
| 1-2 | Poor quality, hard to use |

### Efficiency (15%)

| Score | Meaning |
|-------|---------|
| 9-10 | Optimal approach |
| 7-8 | Good approach with minor inefficiencies |
| 5-6 | Reasonable approach |
| 3-4 | Inefficient but works |
| 1-2 | Very inefficient or wasteful |

### Robustness (10%)

| Score | Meaning |
|-------|---------|
| 9-10 | Excellent error handling and edge cases |
| 7-8 | Good error handling |
| 5-6 | Basic error handling |
| 3-4 | Limited error handling |
| 1-2 | No error handling, fragile |
