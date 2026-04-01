#!/usr/bin/env python3
"""
Aggregate Benchmark - Combine multiple evaluation runs into benchmark results.

This script aggregates results from multiple evaluation runs and produces
benchmark.json with statistics suitable for the benchmark viewer.

Usage:
    python aggregate_benchmark.py --results-dir <path> --output <path> [options]

Options:
    --results-dir PATH      Directory containing eval results
    --output PATH           Output benchmark.json path
    --skill-name NAME       Override skill name
    --verbose               Print detailed progress
"""

import argparse
import json
import statistics
import sys
from datetime import datetime
from pathlib import Path
from typing import Optional


def load_run_results(results_dir: Path) -> list[dict]:
    """Load all run results from the results directory."""
    results = []
    
    # Look for eval-results.json in the directory
    main_results = results_dir / 'eval-results.json'
    if main_results.exists():
        with open(main_results, 'r', encoding='utf-8') as f:
            data = json.load(f)
            if 'runs' in data:
                results.extend(data['runs'])
    
    # Also look for individual run files
    for run_dir in results_dir.glob('eval-*/run-*'):
        grading_file = run_dir / 'grading.json'
        if grading_file.exists():
            with open(grading_file, 'r', encoding='utf-8') as f:
                grading = json.load(f)
                results.append({
                    'eval_id': int(run_dir.parent.name.split('-')[1]),
                    'configuration': 'with_skill' if 'with-skill' in run_dir.name else 'without_skill',
                    'grading': grading,
                })
    
    return results


def calculate_stats(values: list[float]) -> dict:
    """Calculate statistics for a list of values."""
    if not values:
        return {
            'mean': 0.0,
            'std': 0.0,
            'min': 0.0,
            'max': 0.0,
            'count': 0,
        }
    
    return {
        'mean': statistics.mean(values),
        'std': statistics.stdev(values) if len(values) > 1 else 0.0,
        'min': min(values),
        'max': max(values),
        'count': len(values),
    }


def aggregate_benchmark(
    results_dir: str,
    output_path: str,
    skill_name: Optional[str],
    verbose: bool,
) -> dict:
    """Aggregate evaluation results into benchmark format."""
    
    results_path = Path(results_dir)
    runs = load_run_results(results_path)
    
    if verbose:
        print(f"Loaded {len(runs)} runs from {results_dir}")
    
    # Group runs by configuration and eval
    with_skill_runs = [r for r in runs if r.get('configuration') == 'with_skill']
    without_skill_runs = [r for r in runs if r.get('configuration') == 'without_skill']
    
    # Extract skill info from first run or use override
    if skill_name:
        detected_skill_name = skill_name
    elif runs and 'skill_name' in runs[0]:
        detected_skill_name = runs[0]['skill_name']
    else:
        detected_skill_name = 'unknown'
    
    # Build benchmark runs
    benchmark_runs = []
    
    for run in runs:
        eval_id = run.get('eval_id', 0)
        config = run.get('configuration', 'with_skill')
        grading = run.get('grading', {})
        summary = grading.get('summary', {})
        metrics = run.get('metrics', {})
        
        benchmark_runs.append({
            'eval_id': eval_id,
            'eval_name': run.get('prompt', f'Eval #{eval_id}')[:50],
            'configuration': config,
            'result': {
                'pass_rate': summary.get('pass_rate', 0.0),
                'passed': summary.get('passed', 0),
                'total': summary.get('total', 0),
                'time_seconds': metrics.get('duration_seconds', 0),
                'tokens': metrics.get('tokens', 0),
                'errors': 1 if run.get('status') == 'failed' else 0,
            },
        })
    
    # Calculate run summary statistics
    def get_config_stats(runs_list):
        pass_rates = [r['result']['pass_rate'] for r in runs_list]
        times = [r['result']['time_seconds'] for r in runs_list]
        tokens = [r['result']['tokens'] for r in runs_list]
        
        pass_stats = calculate_stats(pass_rates)
        time_stats = calculate_stats(times)
        token_stats = calculate_stats(tokens)
        
        return {
            'mean_pass_rate': pass_stats['mean'],
            'std_pass_rate': pass_stats['std'],
            'min_pass_rate': pass_stats['min'],
            'max_pass_rate': pass_stats['max'],
            'mean_time': time_stats['mean'],
            'mean_tokens': token_stats['mean'],
        }
    
    with_skill_benchmark = [r for r in benchmark_runs if r['configuration'] == 'with_skill']
    without_skill_benchmark = [r for r in benchmark_runs if r['configuration'] == 'without_skill']
    
    run_summary = {}
    if with_skill_benchmark:
        run_summary['with_skill'] = get_config_stats(with_skill_benchmark)
    if without_skill_benchmark:
        run_summary['without_skill'] = get_config_stats(without_skill_benchmark)
    
    # Build final benchmark
    benchmark = {
        'metadata': {
            'skill_name': detected_skill_name,
            'skill_path': str(results_path.absolute()),
            'model': 'default',  # TODO: Extract from results
            'timestamp': datetime.now().isoformat(),
            'num_configurations': len(run_summary),
            'runs_per_config': len(with_skill_benchmark) if with_skill_benchmark else len(without_skill_benchmark),
        },
        'runs': benchmark_runs,
        'run_summary': run_summary,
        'notes': [],
    }
    
    # Save benchmark
    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    
    with open(output, 'w', encoding='utf-8') as f:
        json.dump(benchmark, f, indent=2)
    
    if verbose:
        print(f"Benchmark saved to: {output}")
        print()
        print("Summary:")
        if 'with_skill' in run_summary:
            ws = run_summary['with_skill']
            print(f"  With skill: {ws['mean_pass_rate']:.1%} mean pass rate")
        if 'without_skill' in run_summary:
            wos = run_summary['without_skill']
            print(f"  Without skill: {wos['mean_pass_rate']:.1%} mean pass rate")
    
    return benchmark


def main():
    parser = argparse.ArgumentParser(
        description='Aggregate evaluation results into benchmark format',
    )
    parser.add_argument(
        '--results-dir',
        required=True,
        help='Directory containing eval results',
    )
    parser.add_argument(
        '--output',
        required=True,
        help='Output benchmark.json path',
    )
    parser.add_argument(
        '--skill-name',
        help='Override skill name',
    )
    parser.add_argument(
        '--verbose',
        action='store_true',
        help='Print detailed progress',
    )
    
    args = parser.parse_args()
    
    if not Path(args.results_dir).exists():
        print(f"Error: Results directory does not exist: {args.results_dir}")
        sys.exit(1)
    
    try:
        aggregate_benchmark(
            results_dir=args.results_dir,
            output_path=args.output,
            skill_name=args.skill_name,
            verbose=args.verbose,
        )
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)


if __name__ == '__main__':
    main()
