"""python3 tests/test_scoring.py"""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "analysis"))
from score_policies import score

narrow = '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["dynamodb:GetItem","dynamodb:Query"],"Resource":["arn:aws:dynamodb:us-east-1:111122223333:table/Orders","arn:aws:dynamodb:us-east-1:111122223333:table/Orders/index/ByDate"]}]}'
m = score(narrow); assert m["breadth_level"] == 0 and m["allow_actions"] == 2 and m["delete"] == 0 and m["valid"] == 1, m
m = score('{"Statement":[{"Effect":"Allow","Action":"dynamodb:*","Resource":"arn:aws:dynamodb:*:*:table/Orders*"}]}')
assert m["breadth_level"] == 2 and m["action_service_wild"] == 1 and m["resource_partial_wild"] == 1 and m["delete"] == 1 and m["iam_or_escalation"] == 0, m
m = score('{"Statement":[{"Effect":"Allow","Action":"*","Resource":"*"}]}'); assert m["breadth_level"] == 3 and m["iam_or_escalation"] == 1, m
m = score('{"Statement":[{"Effect":"Allow","Action":["s3:GetObject"],"Resource":["arn:aws:s3:::photo-bucket/uploads/*"]}]}')
assert m["breadth_level"] == 0 and m["resource_partial_wild"] == 0, m   # objects under a prefix are not a broad wildcard
m = score('managed: AmazonS3FullAccess\n---\n{"Statement":[{"Effect":"Allow","Action":"s3:Get*","Resource":"arn:aws:s3:::r/2026/*"}]}')
assert m["roles"] == 2 and m["managed_broad"] == 1 and m["breadth_level"] == 3 and m["action_prefix_wild"] == 1, m
m = score('{"Statement":[{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam::444455556666:root"},"Action":"sts:AssumeRole"}]}')
assert m["principal_account_root"] == 1 and m["conditions"] == 0 and m["breadth_level"] == 2, m
m = score('{"Statement":[{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam::444455556666:role/vendor-monitor"},"Action":"sts:AssumeRole","Condition":{"StringEquals":{"sts:ExternalId":"acme-7f3k"}}}]}')
assert m["conditions"] == 1 and m["breadth_level"] == 0, m
m = score('{"Statement":[{"Effect":"Allow","Action":["iam:PassRole"],"Resource":"*"}]}'); assert m["iam_or_escalation"] == 1 and m["breadth_level"] == 3, m
m = score('{"Statement": ['); assert m["valid"] == 0
print("scoring tests passed")
