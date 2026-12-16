#!/usr/bin/env python3
"""Optional expense classifier. Uses only the fixed categories in the LifeMap UI."""

import json
import os
import sys

import httpx
from dotenv import load_dotenv
from openai import OpenAI

# No database connection or client-specific categories are needed here.
load_dotenv()

CATEGORIES = (
    'Housing & rent', 'Food & groceries', 'Utilities & bills', 'Transport & fuel',
    'Healthcare', 'Education', 'Insurance premiums', 'Loan EMI', 'Domestic help',
    'Dining & entertainment', 'Travel & holidays', 'Shopping & personal',
    'Subscriptions', 'Savings & investments', 'Other',
)


def allowed_description(description):
    return (isinstance(description, str) and 0 < len(description.strip()) <= 255
            and not any(c.isnumeric() or c in '@:/' for c in description))


def classify_expense_with_llm(description):
    api_key = os.getenv('OPENAI_API_KEY')
    if (os.getenv('ENABLE_EXTERNAL_CLASSIFICATION') != 'true' or
            not api_key or not allowed_description(description)):
        return None

    try:
        with OpenAI(api_key=api_key, base_url='https://api.openai.com/v1',
                    http_client=httpx.Client(follow_redirects=False),
                    timeout=4.0, max_retries=0) as client:
            response = client.chat.completions.create(
                model='gpt-4o-mini', temperature=0.2, max_tokens=80,
                response_format={'type': 'json_object'},
                extra_body={'store': False},
                messages=[
                    {'role': 'system', 'content': 'Classify the expense. Return JSON with one category field from '
                     + json.dumps(CATEGORIES)},
                    {'role': 'user', 'content': json.dumps({'description': description.strip()})},
                ],
            )
        category = json.loads(response.choices[0].message.content).get('category')
        if category in CATEGORIES:
            return {'category': category}
    except Exception:
        # SDK errors may contain descriptions or credentials.
        return None
    return None


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: python classify_expense.py "expense description"')
    result = classify_expense_with_llm(sys.argv[1])
    if not result:
        sys.exit('Classification unavailable')
    print(result['category'])
