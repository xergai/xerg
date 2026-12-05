import stripe


def charge(amount: int, customer: str) -> str:
    intent = stripe.PaymentIntent.create(amount=amount, currency="usd", customer=customer)
    return intent.id
