#!/usr/bin/env python3
"""
Run Eval - Execute evaluations against a skill and collect results.

This script runs evaluation test cases against a skill, optionally comparing
skill-assisted vs non-assisted execution, and produces structured results.

Usage:
    python run_eval.py --skill-path <path> --eval-set <path> [options]

Options:
    --skill-path PATH       Path to the skill directory (required)
    --eval-set PATH         Path to evals.json file (required)
    --output PATH           Output directory for results (default: ./eval-results)
    --runs-per-eval N       Number of runs per eval (default: 1)
    --timeout N             Timeout per eval in seconds (default: 120)
    --model MODEL           Model to use (default: from config)
    --compare               Run with and without skill for comparison
    --verbose               Print detailed progress
"""

import argparse
import json
import os
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Optional


def load_evals(eval_path: str) -> dict:
    """Load evaluation definitions from JSON file."""
    with open(eval_path, 'r', encoding='utf-8') as f:
        return json.load(f)


def load_skill_info(skill_path: str) -> dict:
    """Load skill name and description from SKILL.md."""
    import re
    import yaml
    
    skill_md = Path(skill_path) / 'SKILL.md'
    if not skill_md.exists():
        raise FileNotFoundError(f"SKILL.md not found in {skill_path}")
    
    content = skill_md.read_text(encoding='utf-8')
    
    # Extract frontmatter
    match = re.match(r'^---\r?\n([\s\S]*?)\r?\n---', content)
    if not match:
        raise ValueError("Invalid SKILL.md: no frontmatter found")
    
    frontmatter = yaml.safe_load(match.group(1))
    return {
        'name': frontmatter.get('name', 'unknown'),
        'description': frontmatter.get('description', ''),
        'path': str(Path(skill_path).absolute()),
    }


def run_single_eval(
    eval_def: dict,
    skill_info: Optional[dict],
    output_dir: Path,
    timeout: int,
    model: Optional[str],
    verbose: bool,
) -> dict:
    """
    Run a single evaluation and return results.
    
    In a real implementation, this would:
    1. Set up the execution environment
    2. Inject the skill (if provided)
    3. Execute the eval prompt
    4. Collect outputs and metrics
    5. Run the grader
    
    For now, this is a placeholder that documents the expected interface.
    """
    eval_id = eval_def['id']
    prompt = eval_def['prompt']
    expectations = eval_def.get('expectations', [])
    
    if verbose:
        print(f"  Running eval #{eval_id}: {prompt[:50]}...")
    
    start_time = time.time()
    
    # Placeholder for actual execution
    # In production, this would invoke the agent with the prompt
    result = {
        'eval_id': eval_id,
        'prompt': prompt,
        'with_skill': skill_info is not None,
        'skill_name': skill_info['name'] if skill_info else None,
        'started_at': datetime.now().isoformat(),
        'expectations': expectations,
        'grading': {
            'expectations': [
                {
                    'text': exp,
                    'passed': None,  # To be filled by grader
                    'evidence': None,
                }
                for exp in expectations
            ],
            'summary': {
                'passed': 0,
                'failed': 0,
                'total': len(expectations),
                'pass_rate': 0.0,
            },
        },
        'metrics': {
            'duration_seconds': 0,
            'tokens': 0,
            'tool_calls': 0,
        },
        'status': 'pending',  # pending, completed, failed, timeout
        'error': None,
    }
    
    # Simulate execution (placeholder)
    try:
        # TODO: Implement actual agent execution
        # This would involve:
        # 1. Creating a subprocess or API call to the agent
        # 2. Providing the skill context if skill_info is provided
        # 3. Capturing the transcript and outputs
        # 4. Running the grader on the outputs
        
        elapsed = time.time() - start_time
        result['metrics']['duration_seconds'] = elapsed
        result['status'] = 'completed'
        result['completed_at'] = datetime.now().isoformat()
        
        if verbose:
            print(f"    Completed in {elapsed:.1f}s")
            
    except TimeoutError:
        result['status'] = 'timeout'
        result['error'] = f"Eval timed out after {timeout}s"
        if verbose:
            print(f"    Timeout after {timeout}s")
            
    except Exception as e:
        result['status'] = 'failed'
        result['error'] = str(e)
        if verbose:
            print(f"    Failed: {e}")
    
    return result


def run_evals(
    skill_path: str,
    eval_path: str,
    output_dir: str,
    runs_per_eval: int,
    timeout: int,
    model: Optional[str],
    compare: bool,
    verbose: bool,
) -> dict:
    """Run all evaluations and return aggregated results."""
    
    # Load data
    evals_data = load_evals(eval_path)
    skill_info = load_skill_info(skill_path)
    
    if verbose:
        print(f"Skill: {skill_info['name']}")
        print(f"Evals: {len(evals_data['evals'])} test cases")
        print(f"Runs per eval: {runs_per_eval}")
        if compare:
            print("Mode: Comparison (with and without skill)")
        print()
    
    # Create output directory
    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)
    
    # Run evaluations
    results = {
        'metadata': {
            'skill_name': skill_info['name'],
            'skill_path': skill_info['path'],
            'eval_set': str(Path(eval_path).absolute()),
            'model': model or 'default',
            'runs_per_eval': runs_per_eval,
            'compare_mode': compare,
            'started_at': datetime.now().isoformat(),
        },
        'runs': [],
    }
    
    for eval_def in evals_data['evals']:
        eval_id = eval_def['id']
        
        if verbose:
            print(f"Eval #{eval_id}: {eval_def.get('expected_output', 'N/A')}")
        
        # Run with skill
        for run_num in range(runs_per_eval):
            if verbose and runs_per_eval > 1:
                print(f"  Run {run_num + 1}/{runs_per_eval} (with skill)")
            
            run_output_dir = output_path / f"eval-{eval_id}" / f"run-{run_num}-with-skill"
            run_output_dir.mkdir(parents=True, exist_ok=True)
            
            result = run_single_eval(
                eval_def=eval_def,
                skill_info=skill_info,
                output_dir=run_output_dir,
                timeout=timeout,
                model=model,
                verbose=verbose,
            )
            result['run_number'] = run_num
            result['configuration'] = 'with_skill'
            results['runs'].append(result)
        
        # Run without skill (comparison mode)
        if compare:
            for run_num in range(runs_per_eval):
                if verbose and runs_per_eval > 1:
                    print(f"  Run {run_num + 1}/{runs_per_eval} (without skill)")
                
                run_output_dir = output_path / f"eval-{eval_id}" / f"run-{run_num}-without-skill"
                run_output_dir.mkdir(parents=True, exist_ok=True)
                
                result = run_single_eval(
                    eval_def=eval_def,
                    skill_info=None,
                    output_dir=run_output_dir,
                    timeout=timeout,
                    model=model,
                    verbose=verbose,
                )
                result['run_number'] = run_num
                result['configuration'] = 'without_skill'
                results['runs'].append(result)
    
    # Calculate summary
    results['metadata']['completed_at'] = datetime.now().isoformat()
    
    with_skill_runs = [r for r in results['runs'] if r['configuration'] == 'with_skill']
    without_skill_runs = [r for r in results['runs'] if r['configuration'] == 'without_skill']
    
    def calc_summary(runs):
        if not runs:
            return None
        completed = [r for r in runs if r['status'] == 'completed']
        return {
            'total_runs': len(runs),
            'completed': len(completed),
            'failed': len([r for r in runs if r['status'] == 'failed']),
            'timeout': len([r for r in runs if r['status'] == 'timeout']),
            'mean_pass_rate': 0.0,  # Placeholder - would be calculated from grading
        }
    
    results['summary'] = {
        'with_skill': calc_summary(with_skill_runs),
        'without_skill': calc_summary(without_skill_runs) if compare else None,
    }
    
    # Save results
    results_path = output_path / 'eval-results.json'
    with open(results_path, 'w', encoding='utf-8') as f:
        json.dump(results, f, indent=2)
    
    if verbose:
        print()
        print(f"Results saved to: {results_path}")
    
    return results


def main():
    parser = argparse.ArgumentParser(
        description='Run evaluations against a skill',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        '--skill-path',
        required=True,
        help='Path to the skill directory',
    )
    parser.add_argument(
        '--eval-set',
        required=True,
        help='Path to evals.json file',
    )
    parser.add_argument(
        '--output',
        default='./eval-results',
        help='Output directory for results (default: ./eval-results)',
    )
    parser.add_argument(
        '--runs-per-eval',
        type=int,
        default=1,
        help='Number of runs per eval (default: 1)',
    )
    parser.add_argument(
        '--timeout',
        type=int,
        default=120,
        help='Timeout per eval in seconds (default: 120)',
    )
    parser.add_argument(
        '--model',
        help='Model to use (default: from config)',
    )
    parser.add_argument(
        '--compare',
        action='store_true',
        help='Run with and without skill for comparison',
    )
    parser.add_argument(
        '--verbose',
        action='store_true',
        help='Print detailed progress',
    )
    
    args = parser.parse_args()
    
    # Validate paths
    if not Path(args.skill_path).exists():
        print(f"Error: Skill path does not exist: {args.skill_path}")
        sys.exit(1)
    
    if not Path(args.eval_set).exists():
        print(f"Error: Eval set does not exist: {args.eval_set}")
        sys.exit(1)
    
    # Run evaluations
    try:
        results = run_evals(
            skill_path=args.skill_path,
            eval_path=args.eval_set,
            output_dir=args.output,
            runs_per_eval=args.runs_per_eval,
            timeout=args.timeout,
            model=args.model,
            compare=args.compare,
            verbose=args.verbose,
        )
        
        # Print summary
        print()
        print("Summary:")
        print(f"  Total runs: {len(results['runs'])}")
        if results['summary']['with_skill']:
            ws = results['summary']['with_skill']
            print(f"  With skill: {ws['completed']}/{ws['total_runs']} completed")
        if results['summary']['without_skill']:
            wos = results['summary']['without_skill']
            print(f"  Without skill: {wos['completed']}/{wos['total_runs']} completed")
            
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)


if __name__ == '__main__':
    main()
