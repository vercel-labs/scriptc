def classify(n: int) -> str:
    if n < 0:
        return "negative"
    if n == 0:
        return "zero"
    return "positive"


print(classify(-2))
print(classify(0))
print(classify(7))
