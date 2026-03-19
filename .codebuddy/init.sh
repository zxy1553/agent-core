#!/bin/bash
# agent-core Context Recovery Script
# Run at the start of each new agent session: source .codebuddy/init.sh

echo "========================================="
echo "  agent-core Environment Check"
echo "========================================="
echo ""

# Node.js version
echo "-- Node.js --"
node --version 2>/dev/null || echo "  [WARN] Node.js not found"

# npm version
echo "-- npm --"
npm --version 2>/dev/null || echo "  [WARN] npm not found"

# TypeScript version
echo "-- TypeScript --"
npx tsc --version 2>/dev/null || echo "  [WARN] tsc not found"

echo ""
echo "-- Git Status --"
git status --short
echo ""

echo "-- Recent Commits --"
git log --oneline -n 10
echo ""

echo "-- Dependencies --"
if [ -d "node_modules" ]; then
  echo "  node_modules: installed"
else
  echo "  [WARN] node_modules missing. Run: npm install"
fi

echo ""
echo "-- Build Status --"
if [ -d "dist" ]; then
  echo "  dist/: exists"
else
  echo "  [WARN] dist/ missing. Run: npm run build"
fi

echo ""
echo "-- .env Config --"
if [ -f ".env" ]; then
  echo "  .env: present"
  # Check key vars without exposing values
  grep -q "TIMI_API_KEY" .env && echo "  TIMI_API_KEY: set" || echo "  [WARN] TIMI_API_KEY: not set"
  grep -q "TIMI_BASE_URL" .env && echo "  TIMI_BASE_URL: set" || echo "  [WARN] TIMI_BASE_URL: not set"
else
  echo "  [WARN] .env missing. Copy from .env.example"
fi

echo ""
echo "-- Test Quick Check --"
echo "  Run 'npm test' for full test results"
echo ""
echo "========================================="
echo "  Environment check complete."
echo "========================================="
