#!/usr/bin/env python3
"""Optional server-to-server classifier. No browser or database access."""

import hmac
import os
import re

from flask import Flask, jsonify, request

from classify_expense import allowed_description, classify_expense_with_llm

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 4096


@app.after_request
def private_response(response):
    response.headers['Cache-Control'] = 'private, no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response


@app.post('/classify')
def classify_expense():
    token = os.getenv('CLASSIFIER_SERVICE_TOKEN', '')
    if (os.getenv('ENABLE_EXTERNAL_CLASSIFICATION') != 'true' or
            not re.fullmatch(r'[!-~]{32,256}', token)):
        return jsonify({'error': 'Classification unavailable'}), 503
    supplied = request.headers.get('Authorization', '').encode()
    if not hmac.compare_digest(supplied, ('Bearer ' + token).encode()):
        return jsonify({'error': 'Authentication required'}), 401

    data = request.get_json(silent=True)
    if (not isinstance(data, dict) or set(data) != {'description'}
            or not allowed_description(data['description'])):
        return jsonify({'error': 'Invalid description'}), 400

    result = classify_expense_with_llm(data['description'])
    if result is None:
        return jsonify({'error': 'Classification unavailable'}), 503
    return jsonify(result)


@app.get('/health')
def health():
    return jsonify({'status': 'ok'})


if __name__ == '__main__':
    port = int(os.getenv('PORT', os.getenv('CLASSIFIER_PORT', '5001')))
    app.run(host='0.0.0.0', port=port, debug=False)
