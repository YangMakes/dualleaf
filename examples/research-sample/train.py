"""Deterministic teaching example. Run with Python 3, no dependencies."""
import json
from pathlib import Path

root = Path(__file__).parent
train = [(-2, -3), (-1, -1), (0, 1), (1, 3), (2, 5)]
test = [(3, 7), (4, 9)]

def fit(rate, steps):
    w = b = 0
    for _ in range(steps):
        residual = [w*x+b-y for x, y in train]
        w -= rate*sum(x*r for (x,_), r in zip(train, residual))/len(train)
        b -= rate*sum(residual)/len(train)
    return sum(abs(w*x+b-y) for x,y in test)/len(test)

results = []
for name in ['short', 'long']:
    cfg = json.loads((root / (name+'.json')).read_text())
    loss = fit(**cfg)
    results.append(dict(subject=name, dataset='AffineToy', split='test',
        metric='MAE', value=loss, unit='units', aggregation='mean'))
    print(name, cfg, 'completed', loss)
(root/'summary.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in results))
try:
    fit(rate='invalid', steps=1)
except TypeError as err:
    (root/'failure.log').write_text('invalid rate, run aborted: '+str(err)+'\n')
