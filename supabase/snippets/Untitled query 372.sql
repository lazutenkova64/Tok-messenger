-- Разрешаем отправлять сообщения авторизованным пользователям
CREATE POLICY "Enable insert for authenticated users only"
ON public.messages
FOR INSERT
TO authenticated
WITH CHECK (true);

-- Разрешаем читать сообщения (для локального теста)
CREATE POLICY "Enable read access for all users"
ON public.messages
FOR SELECT
USING (true);

-- Разрешаем обновлять (например, ставить read_at)
CREATE POLICY "Enable update for authenticated users only"
ON public.messages
FOR UPDATE
TO authenticated
USING (true)
WITH CHECK (true);