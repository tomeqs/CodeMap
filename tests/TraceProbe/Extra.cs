namespace Probe.Orders;

public static class Extra
{
    public static void Wait() => new OrderService().Both().Wait();

    public static void Multiline() => throw new InvalidOperationException("line one\nline two\nline three");

    public static async Task AsyncLambda()
    {
        Func<Task> f = async () => { await Task.Yield(); throw new InvalidOperationException("async lambda"); };
        await f();
    }

    public static void WaitAll() => Task.WaitAll(Task.Run(First), Task.Run(Second));

    private static void First() => throw new InvalidOperationException("first");

    private static void Second()
    {
        Thread.Sleep(50);
        throw new TimeoutException("second");
    }
}
