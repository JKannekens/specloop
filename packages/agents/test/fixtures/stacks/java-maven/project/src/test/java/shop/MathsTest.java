package shop;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class MathsTest {
    @Test
    void adds() {
        assertEquals(5, Maths.add(2, 3));
    }
}
