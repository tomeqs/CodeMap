namespace Probe.Orders;

public interface IValidator { void Validate(); }

public class OrderService : IValidator
{
    public async Task PlaceAsync(int id)
    {
        await Task.Yield();
        await SaveAsync(id);
    }

    private async Task SaveAsync(int id)
    {
        await Task.Delay(1);
        throw new InvalidOperationException($"Order {id} could not be saved");
    }

    public IEnumerable<int> Lines()
    {
        yield return 1;
        throw new InvalidOperationException("no more lines");
    }

    public List<int> Totals() => new[] { 1, 0 }.Select(x => 10 / x).ToList();

    public void Capture(int n)
    {
        var limit = n;
        Action a = () => { if (limit > 0) throw new ArgumentOutOfRangeException(nameof(n), "captured"); };
        a();
    }

    public void WithLocal()
    {
        Check(3);
        void Check(int x) => throw new ArgumentException($"bad {x}");
    }

    void IValidator.Validate() => throw new NotImplementedException("explicit");

    public void Wrap()
    {
        try { Totals(); }
        catch (Exception ex) { throw new ApplicationException("Totals failed", ex); }
    }

    public async Task Both()
    {
        await Task.WhenAll(Task.Run(() => throw new InvalidOperationException("first")), Task.Run(() => throw new TimeoutException("second")));
    }

    public void Add(int a) => throw new InvalidOperationException("one");
    public void Add(int a, string b) => throw new InvalidOperationException("two");
}

public class Repository<T> where T : class
{
    public T Get<TKey>(TKey key) => throw new KeyNotFoundException($"{typeof(T).Name} {key}");
}

public class Outer
{
    public class Inner
    {
        public void Fail() => throw new InvalidOperationException("nested");
    }
}

public class Order
{
    public Order(int quantity)
    {
        if (quantity < 0) throw new ArgumentOutOfRangeException(nameof(quantity));
        Quantity = quantity;
    }

    public int Quantity { get; }
    public decimal Total => throw new InvalidOperationException("no price");
}

public static class Settings
{
    public static readonly string Value = Load();
    private static string Load() => throw new FileNotFoundException("settings.json");
}

public readonly record struct Money(decimal Amount)
{
    public static Money operator +(Money a, Money b) => a.Amount + b.Amount < 0 ? throw new OverflowException("negative") : new Money(a.Amount + b.Amount);
}

public record Point(int X, int Y)
{
    public double Distance() => throw new ArithmeticException($"{X},{Y}");
}
