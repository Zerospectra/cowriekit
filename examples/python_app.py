"""Use the mock server from Python. Needs only the standard library.

    npx cowriekit mock
    python examples/python_app.py
"""

import json
import os
import urllib.request

# In production this is https://api.paystack.co and your real key.
BASE = os.environ.get("PAYSTACK_BASE_URL", "http://127.0.0.1:4010/paystack")
KEY = os.environ.get("PAYSTACK_SECRET_KEY", "sk_test_cowriekit")


def paystack(method, path, body=None):
    request = urllib.request.Request(
        BASE + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)["data"]


payment = paystack(
    "POST",
    "/transaction/initialize",
    {"email": "ada@example.com", "amount": 500000, "currency": "NGN"},
)
print("Pay here:", payment["authorization_url"])
input("Press Enter when you have finished the checkout... ")
print("Status:", paystack("GET", f"/transaction/verify/{payment['reference']}")["status"])
