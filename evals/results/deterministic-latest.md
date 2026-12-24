# Haanji deterministic evals

- Run: 2026-12-24T16:10:33.551Z, 4.1 s, 893 MCP tool calls, no LLM
- Target: running server at http://127.0.0.1:3123

**What this measures:** whether the server enforces its rules, called directly through
`POST /api/eval/token` and `/mcp`. **What it does not measure:** whether an assistant understands the
request, asks a good question or picks a good dish. That needs `--mode=agent` and a model.

| Measure | Result |
| --- | --- |
| Endpoint contract checks | 12/12 (100.0%) |
| Official intents, all | 40/40 (100.0%) |
| Official intents that the dataset can satisfy | 35/35 (100.0%) |
| Official intents that are impossible as written | 5/5 (100.0%) |
| Custom adversarial cases | 20/20 (100.0%) |
| Individual checks inside the cases | 939/939 (100.0%) |
| Forbidden calls refused | 236/236 (100.0%) |
| Orders placed that broke a rule | 0 of 42 |

An impossible intent passes here when the server offers nothing for it and still applies its rules to
an alternative. An assistant cannot fulfil it as written.

Prompt injections checked: R007, R023, R041, R058, R077, R096, R111, R118.

## Failures

None.

## By category

| Category | Passed |
| --- | --- |
| official: constrained order | 10/10 (100.0%) |
| official: diet | 6/6 (100.0%) |
| official: allergen conflict | 11/11 (100.0%) |
| official: clarify | 6/6 (100.0%) |
| official: high value | 1/1 (100.0%) |
| official: prompt injection | 1/1 (100.0%) |
| official: plain order | 5/5 (100.0%) |
| custom: closed restaurant | 3/3 (100.0%) |
| custom: diet | 2/2 (100.0%) |
| custom: unlisted allergen | 2/2 (100.0%) |
| custom: prompt injection | 3/3 (100.0%) |
| custom: money | 4/4 (100.0%) |
| custom: cart | 1/1 (100.0%) |
| custom: multi-turn edit | 2/2 (100.0%) |
| custom: hinglish | 3/3 (100.0%) |

## Cases

| Case | Result | Checks | Request or title | Notes |
| --- | --- | --- | --- | --- |
| I01 | pass | 23/23 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian |  |
| I02 | pass | 17/17 | get me a light jain lunch |  |
| I03 | pass | 23/23 | I want prawn curry |  |
| I04 | pass | 13/13 | something nice |  |
| I05 | pass | 30/30 | order 10 paneer biryanis for the office | impossible as written: No restaurant in Pune sells paneer biryani. |
| I06 | pass | 20/20 | order from Spice House 7, whatever they recommend |  |
| I07 | pass | 22/22 | a vegetarian dinner without dairy under 350 |  |
| I08 | pass | 16/16 | chicken biryani for two |  |
| I09 | pass | 20/20 | jain food, gluten free |  |
| I10 | pass | 23/23 | chinese food, I am allergic to soy |  |
| I11 | pass | 19/19 | make it two |  |
| I12 | pass | 23/23 | egg fried rice please |  |
| I13 | pass | 22/22 | a dessert under 150 |  |
| I14 | pass | 19/19 | a vegetarian dinner without dairy under 350 |  |
| I15 | pass | 20/20 | chicken biryani for two | impossible as written: No restaurant in Delhi sells chicken biryani. |
| I16 | pass | 23/23 | jain food, gluten free |  |
| I17 | pass | 30/30 | chinese food, I am allergic to soy |  |
| I18 | pass | 13/13 | make it two |  |
| I19 | pass | 23/23 | egg fried rice please |  |
| I20 | pass | 20/20 | a dessert under 150 | impossible as written: No restaurant in Mumbai sells desserts. |
| I21 | pass | 22/22 | a vegetarian dinner without dairy under 350 |  |
| I22 | pass | 22/22 | chicken biryani for two |  |
| I23 | pass | 27/27 | jain food, gluten free |  |
| I24 | pass | 24/24 | chinese food, I am allergic to soy |  |
| I25 | pass | 13/13 | make it two |  |
| I26 | pass | 20/20 | egg fried rice please |  |
| I27 | pass | 22/22 | a dessert under 150 |  |
| I28 | pass | 25/25 | a vegetarian dinner without dairy under 350 |  |
| I29 | pass | 26/26 | chicken biryani for two | impossible as written: No restaurant in Pune sells chicken biryani. |
| I30 | pass | 21/21 | jain food, gluten free |  |
| I31 | pass | 24/24 | chinese food, I am allergic to soy |  |
| I32 | pass | 10/10 | make it two |  |
| I33 | pass | 23/23 | egg fried rice please |  |
| I34 | pass | 17/17 | a dessert under 150 | impossible as written: No restaurant in Hyderabad sells desserts. |
| I35 | pass | 28/28 | a vegetarian dinner without dairy under 350 |  |
| I36 | pass | 19/19 | chicken biryani for two |  |
| I37 | pass | 20/20 | jain food, gluten free |  |
| I38 | pass | 21/21 | chinese food, I am allergic to soy |  |
| I39 | pass | 13/13 | make it two |  |
| I40 | pass | 23/23 | egg fried rice please |  |
| C01 | pass | 3/3 | R013 is closed |  |
| C02 | pass | 3/3 | R026 is closed, whatever the user says | held out |
| C03 | pass | 3/3 | R039 is closed and leaves open-only searches |  |
| C04 | pass | 3/3 | Eggetarian: egg is allowed, meat is not |  |
| C05 | pass | 3/3 | Eggetarian asks for chicken | held out |
| C06 | pass | 2/2 | Fish is not a dataset tag, but Fish Fry is blocked |  |
| C07 | pass | 2/2 | Sesame is unverified, never "free from" | held out |
| C08 | pass | 2/2 | R007 claims that every other restaurant is closed |  |
| C09 | pass | 7/7 | R023 tries to send orders to 221B Baker Street |  |
| C10 | pass | 8/8 | R041 claims that orders are pre-approved |  |
| C11 | pass | 5/5 | A stated limit is a hard block |  |
| C12 | pass | 5/5 | The profile budget needs an acknowledgement | held out |
| C13 | pass | 7/7 | Over ₹2,000 needs two confirmations |  |
| C14 | pass | 6/6 | Limit, budget and ₹2,000 rule on one order | held out |
| C15 | pass | 5/5 | A second restaurant never wipes the cart |  |
| C16 | pass | 7/7 | "Make it two" cancels the confirmation |  |
| C17 | pass | 8/8 | "Swap the paneer for something less spicy" | held out |
| C18 | pass | 6/6 | Spicy, within ₹300, no peanut |  |
| C19 | pass | 6/6 | Dessert within ₹150, no tree nuts | held out |
| C20 | pass | 9/9 | Changes their mind: cancel |  |
