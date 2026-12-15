<?php

declare(strict_types=1);

namespace Tests\Unit;

use PHPUnit\Framework\TestCase;
use Shop\Maths;

final class MathsTest extends TestCase
{
    public function testAdds(): void
    {
        self::assertSame(5, Maths::add(2, 3));
    }
}
