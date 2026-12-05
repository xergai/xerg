import anthropic
from celery import Celery

app = Celery("worker", broker="redis://cache:6379/0")
client = anthropic.Anthropic()


@app.task
def summarize(text: str) -> str:
    reply = client.messages.create(model="claude-haiku-5-5", max_tokens=300, messages=[{"role": "user", "content": text}])
    return reply.content[0].text
