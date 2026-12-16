"""Run with python -B -m unittest discover -s tests -p test_classifier.py."""

import os
import unittest
from unittest.mock import patch

import expense_classifier_service as service


class ClassifierTests(unittest.TestCase):
    def setUp(self):
        self.client = service.app.test_client()
        self.token = 'a' * 32
        self.headers = {'Authorization': 'Bearer ' + self.token}
        self.data = {'description': 'Chess lessons'}
        settings = patch.dict(os.environ, {
            'CLASSIFIER_SERVICE_TOKEN': self.token,
            'ENABLE_EXTERNAL_CLASSIFICATION': 'true',
            'OPENAI_API_KEY': 'offline-test-only',
        })
        settings.start()
        self.addCleanup(settings.stop)
        provider = patch('classify_expense.OpenAI')
        self.mock = provider.start()
        self.addCleanup(provider.stop)

    def test_opt_in_and_bearer_required_before_processing(self):
        for key in ['ENABLE_EXTERNAL_CLASSIFICATION', 'CLASSIFIER_SERVICE_TOKEN']:
            with patch.dict(os.environ, {key: ''}):
                self.assertEqual(self.client.post('/classify', headers=self.headers, json=self.data).status_code, 503)
        self.assertEqual(self.client.post('/classify', json=self.data).status_code, 401)
        self.mock.assert_not_called()

    def test_description_only(self):
        for invalid in [{'user_id': 10, **self.data}, [], {'description': 'sample@bank'},
                        {'description': 14}, {'description': 'x' * 256}]:
            result = self.client.post('/classify', json=invalid, headers=self.headers)
            self.assertEqual(result.status_code, 400)
            self.assertIn('no-store', result.headers['Cache-Control'])
            self.assertNotIn('Access-Control-Allow-Origin', result.headers)
        self.mock.assert_not_called()

    def test_only_fixed_categories_returned_and_errors_are_private(self):
        provider = self.mock.return_value.__enter__.return_value.chat.completions.create
        reply = provider.return_value.choices[0].message
        reply.content = '{"category":"Education","notes":"fixture"}'
        with patch('classify_expense.httpx.Client'):
            result = self.client.post('/classify', json=self.data, headers=self.headers)
            self.assertEqual(result.get_json(), {'category': 'Education'})
            reply.content = '{"category":"fixture"}'
            self.assertEqual(self.client.post('/classify', json=self.data, headers=self.headers).status_code, 503)
            provider.side_effect = RuntimeError('private-fixture')
            result = self.client.post('/classify', json=self.data, headers=self.headers)
            self.assertEqual(result.status_code, 503)
            self.assertNotIn(b'private-fixture', result.data)
